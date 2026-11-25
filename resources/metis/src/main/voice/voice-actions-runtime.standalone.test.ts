import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_VOICE_ACTIONS_SETTINGS } from '@shared/voice-actions-settings'
import { VOICE_ACTIONS_IPC } from '@shared/voice/voice-turn'
import type { InputSessionLease } from '@shared/input-session'
import type { DictationStatus } from '@shared/dictation-status'
import type { DictationCaptureHost, DictationCaptureSink } from '../features/dictation'
import type { ChordWatcherEvent, ChordWatcherStatus } from './chord-watcher'
import type { VoiceChordWiringDeps } from './chord-wiring'
import type { VoiceTurnClaim } from './voice-session'
import { createVoiceActionsRuntime, type VoiceActionsRuntimeDeps } from './voice-actions-runtime'

vi.mock('../logger', () => ({ auditLog: vi.fn() }))

const wiringCalls: VoiceChordWiringDeps[] = []
const fakeChord = (): Record<string, unknown> => ({
  start: vi.fn(),
  refresh: vi.fn(),
  onSignedIn: vi.fn(),
  onInputSessionStop: vi.fn(),
  stop: vi.fn(),
  suspendedReason: () => null,
  status: (): ChordWatcherStatus => 'running'
})
vi.mock('./chord-wiring', () => ({
  createVoiceChordWiring: (deps: VoiceChordWiringDeps) => {
    wiringCalls.push(deps)
    return fakeChord()
  }
}))

const frame = { webContentsId: 7, frameId: '12:3', isTopFrame: true, url: 'app://metis/index.html' }

interface FakeCapture extends DictationCaptureHost {
  sink: DictationCaptureSink
  begins: Array<{ turnId: string; maxMs: number }>
  ends: Array<{ turnId: string; cancelled: boolean }>
  shown: DictationStatus[]
  configured: Array<{ enabled: boolean; warmMs: number; cues?: boolean }>
  state: { busy: boolean; canShow: boolean }
  arms: number
  disarms: number
}

function fakeCapture(): FakeCapture {
  const state = { busy: false, canShow: true }
  const cap: FakeCapture = {
    sink: undefined as unknown as DictationCaptureSink,
    begins: [],
    ends: [],
    shown: [],
    configured: [],
    state,
    arms: 0,
    disarms: 0,
    arm: () => void (cap.arms += 1),
    disarm: () => void (cap.disarms += 1),
    attach: (sink) => void (cap.sink = sink),
    begin: (turn) => {
      cap.begins.push(turn)
      state.busy = true
    },
    end: (turn) => {
      cap.ends.push(turn)
      if (turn.cancelled) state.busy = false
    },
    busy: () => state.busy,
    canShow: () => state.canShow,
    show: (status) => void cap.shown.push(status),
    configure: (options) => void cap.configured.push(options),
    dispose: vi.fn()
  }
  return cap
}

function setup(over: { visible?: boolean; stored?: Partial<typeof DEFAULT_VOICE_ACTIONS_SETTINGS> } = {}) {
  wiringCalls.length = 0
  const sent: Array<{ channel: string; payload: unknown }> = []
  const notified: string[] = []
  const handled: Array<{ text: string; claim: VoiceTurnClaim }> = []
  const state = {
    lease: null as InputSessionLease | null,
    meeting: false,
    visible: over.visible ?? false,
    auth: true,
    stored: { ...DEFAULT_VOICE_ACTIONS_SETTINGS, ...over.stored }
  }
  const authority = {
    get activeLease() {
      return state.lease
    },
    get hasMeetingReservation() {
      return state.meeting
    },
    hardStop: vi.fn()
  }
  const activation = { mintFromHardware: vi.fn(() => true), revokeHardware: vi.fn() }
  const capture = fakeCapture()
  const deps: VoiceActionsRuntimeDeps = {
    platform: 'darwin',
    qaIdentity: true,
    getSettings: () => ({ voiceActions: state.stored }),
    requireAuth: () => state.auth,
    authority: authority as never,
    activation,
    mainFrame: () => frame,
    window: () => ({
      isDestroyed: () => false,
      isVisible: () => state.visible,
      webContents: { send: (channel: string, payload: unknown) => void sent.push({ channel, payload }) }
    }),
    onboardingActive: () => false,
    availability: () => ({ ok: true }),
    parakeet: { refreshPresence: vi.fn(async () => true), ensure: vi.fn(async () => {}), release: vi.fn(async () => {}) },
    speechBusy: () => false,
    voice: { capture },
    turns: { handle: (text, claim) => void handled.push({ text, claim }) },
    notify: (message) => void notified.push(message),
    audit: vi.fn(),
    newTurnId: (() => {
      let n = 0
      return () => `v-${++n}`
    })()
  }
  const runtime = createVoiceActionsRuntime(deps)
  const wiring = (): VoiceChordWiringDeps => wiringCalls[0] as VoiceChordWiringDeps
  const emit = (event: ChordWatcherEvent): void => runtime.onChordEvent(event)
  const release: ChordWatcherEvent = { type: 'released', reason: 'release' }
  return { runtime, deps, state, authority, activation, capture, sent, notified, handled, wiring, emit, release }
}

describe('hold-to-talk through the standalone capture host', () => {
  it('arms the microphone on key-down, only when a hold would be accepted', () => {
    const h = setup()
    h.runtime.start()
    h.wiring().onPending?.('start')
    expect(h.capture.arms).toBe(1)
    h.wiring().onPending?.('cancel')
    expect(h.capture.disarms).toBe(1)
  })

  it.each([
    ['signed out', (h: ReturnType<typeof setup>) => void (h.state.auth = false)],
    ['a meeting', (h: ReturnType<typeof setup>) => void (h.state.meeting = true)],
    ['a panel lease', (h: ReturnType<typeof setup>) => void (h.state.lease = { source: 'click', purpose: 'command', activation: 'explicit' } as never)],
    ['a live capture', (h: ReturnType<typeof setup>) => void (h.capture.state.busy = true)]
  ])('does not open the microphone on key-down when %s', (_name, prepare) => {
    const h = setup()
    h.runtime.start()
    prepare(h)
    h.wiring().onPending?.('start')
    expect(h.capture.arms).toBe(0)
  })

  it('does not arm when voice actions are switched off', () => {
    const h = setup({ stored: { enabled: false } })
    h.runtime.start()
    h.wiring().onPending?.('start')
    expect(h.capture.arms).toBe(0)
  })

  it('starts the turn in the capture host with the Métis window hidden, and tells the renderer nothing to capture', () => {
    const h = setup({ visible: false })
    h.runtime.start()
    h.emit({ type: 'armed' })
    expect(h.capture.begins).toEqual([{ turnId: 'v-1', maxMs: 15_000 }])
    expect(h.sent.filter((m) => m.channel === VOICE_ACTIONS_IPC.begin)).toEqual([])
    expect(h.runtime.snapshot()).toMatchObject({ state: 'listening', capturing: false })
  })

  it('mints no activation and starts no lease: the watcher verdict and the main-owned turn are the authority', () => {
    const h = setup()
    h.runtime.start()
    h.emit({ type: 'armed' })
    h.emit(h.release)
    expect(h.activation.mintFromHardware).not.toHaveBeenCalled()
    expect(h.authority.hardStop).not.toHaveBeenCalled()
  })

  it('a refusal opens nothing in the capture host', () => {
    const h = setup()
    h.runtime.start()
    h.state.meeting = true
    h.emit({ type: 'armed' })
    expect(h.capture.begins).toEqual([])
    expect(h.runtime.snapshot()).toMatchObject({ state: 'failed', reason: 'meeting_recording' })
  })

  it('release seals the turn; the microphone going live updates the snapshot', () => {
    const h = setup()
    h.runtime.start()
    h.emit({ type: 'armed' })
    h.capture.sink.capturing('v-1')
    expect(h.runtime.snapshot()).toMatchObject({ state: 'listening', capturing: true })
    h.emit(h.release)
    expect(h.capture.ends).toEqual([{ turnId: 'v-1', cancelled: false }])
    expect(h.runtime.snapshot().state).toBe('thinking')
  })

  it('hands the recognized text to the existing voice pipeline with a valid single-use claim, then goes idle', () => {
    const h = setup()
    h.runtime.start()
    h.emit({ type: 'armed' })
    h.emit(h.release)
    h.capture.sink.transcript('v-1', 'what is on my calendar')
    expect(h.handled).toHaveLength(1)
    expect(h.handled[0]?.text).toBe('what is on my calendar')
    expect(h.handled[0]?.claim.valid()).toBe(true)
    expect(h.handled[0]?.claim.consume()).toBe(true)
    expect(h.runtime.snapshot().state).toBe('idle')
  })

  it('ignores a transcript for a turn that is not the live one, and a second delivery', () => {
    const h = setup()
    h.runtime.start()
    h.emit({ type: 'armed' })
    h.emit(h.release)
    h.capture.sink.transcript('someone-else', 'do something')
    expect(h.handled).toEqual([])
    h.capture.sink.transcript('v-1', 'once')
    h.capture.sink.transcript('v-1', 'twice')
    expect(h.handled.map((x) => x.text)).toEqual(['once'])
  })

  it('a transcript that arrives before release (still listening) is not an action', () => {
    const h = setup()
    h.runtime.start()
    h.emit({ type: 'armed' })
    h.capture.sink.transcript('v-1', 'too early')
    expect(h.handled).toEqual([])
  })

  it('text from a renderer lease is never a voice turn when the standalone capture owns the hold', () => {
    const h = setup()
    h.runtime.start()
    h.emit({ type: 'armed' })
    h.emit(h.release)
    h.state.lease = { source: 'push-to-talk', purpose: 'command', activation: 'explicit', sessionId: 's' } as never
    expect(h.runtime.onTranscript('forged')).toBe(true)
    expect(h.handled).toEqual([])
  })

  it('no speech and a failed microphone end the turn with their fixed sentences', () => {
    const h = setup()
    h.runtime.start()
    h.emit({ type: 'armed' })
    h.emit(h.release)
    h.capture.sink.nothing('v-1', 'no_speech')
    expect(h.runtime.snapshot()).toMatchObject({ state: 'failed', reason: 'no_speech' })

    const g = setup()
    g.runtime.start()
    g.emit({ type: 'armed' })
    g.capture.sink.failed('v-1', 'microphone_denied')
    expect(g.runtime.snapshot()).toMatchObject({ state: 'failed', reason: 'microphone_unavailable' })
    expect(g.capture.ends.at(-1)).toEqual({ turnId: 'v-1', cancelled: true })
  })

  it('Escape abandons the turn; a focus change does not (asking a question while switching apps is normal)', () => {
    const h = setup()
    h.runtime.start()
    h.emit({ type: 'armed' })
    h.capture.sink.abandon('focus')
    expect(h.runtime.snapshot().state).toBe('listening')
    h.capture.sink.abandon('escape')
    expect(h.runtime.snapshot().state).toBe('idle')
    expect(h.capture.ends.at(-1)).toEqual({ turnId: 'v-1', cancelled: true })
  })

  it('hiding the Métis window does not end a standalone turn, but signing out does', () => {
    const h = setup()
    h.runtime.start()
    h.emit({ type: 'armed' })
    h.runtime.onHardStop('window-hidden')
    h.runtime.onHardStop('owner-replaced')
    expect(h.runtime.snapshot().state).toBe('listening')
    h.runtime.onHardStop('sign-out')
    expect(h.runtime.snapshot()).toMatchObject({ state: 'failed', reason: 'session_ended' })
  })

  it('a meeting starting, a lock and a suspend still end it', () => {
    for (const end of [
      (h: ReturnType<typeof setup>) => h.runtime.onMeetingReserved(),
      (h: ReturnType<typeof setup>) => h.runtime.onHardStop('screen-locked'),
      (h: ReturnType<typeof setup>) => h.runtime.onHardStop('system-suspend')
    ]) {
      const h = setup()
      h.runtime.start()
      h.emit({ type: 'armed' })
      end(h)
      expect(h.runtime.snapshot().state).toBe('failed')
      expect(h.capture.ends.at(-1)).toEqual({ turnId: 'v-1', cancelled: true })
    }
  })

  it('draws the indicator while the Métis window is hidden, and leaves it to the pill while the window is shown', () => {
    const hidden = setup({ visible: false })
    hidden.runtime.start()
    hidden.emit({ type: 'armed' })
    hidden.capture.sink.capturing('v-1')
    expect(hidden.capture.shown.map((s) => s.state)).toContain('listening')
    expect(hidden.capture.shown.map((s) => s.state)).toContain('starting')

    const visible = setup({ visible: true })
    visible.runtime.start()
    visible.emit({ type: 'armed' })
    visible.capture.sink.capturing('v-1')
    expect(visible.capture.shown.filter((s) => s.state !== 'idle' && s.state !== 'off')).toEqual([])
  })

  it('a failure while hidden is shown in the indicator, with a system notice only when the indicator cannot show', () => {
    const a = setup()
    a.runtime.start()
    a.emit({ type: 'armed' })
    a.capture.sink.failed('v-1', 'device_missing')
    expect(a.notified).toEqual([])
    expect(a.capture.shown.at(-1)).toMatchObject({ state: 'failed' })

    const b = setup()
    b.capture.state.canShow = false
    b.runtime.start()
    b.emit({ type: 'armed' })
    b.capture.sink.failed('v-1', 'device_missing')
    expect(b.notified).toHaveLength(1)
  })

  it('keeps the shared window ready while voice actions are on, and says so when they go off', () => {
    const h = setup()
    h.runtime.start()
    expect(h.capture.configured.at(-1)).toMatchObject({ enabled: true, warmMs: 0 })
    h.state.stored = { ...h.state.stored, enabled: false }
    h.runtime.refresh()
    expect(h.capture.configured.at(-1)).toMatchObject({ enabled: false })
  })

  it('a renderer report can end the turn but cannot say the microphone is live or seal it early', () => {
    const h = setup()
    h.runtime.start()
    h.emit({ type: 'armed' })
    expect(h.runtime.report({ turnId: 'v-1', phase: 'capturing' })).toEqual({ ok: true })
    expect(h.runtime.snapshot()).toMatchObject({ state: 'listening', capturing: false })
    h.runtime.report({ turnId: 'v-1', phase: 'device_changed' })
    expect(h.runtime.snapshot().state).toBe('listening')
    expect(h.capture.ends).toEqual([])
    h.runtime.report({ turnId: 'v-1', phase: 'failed', reason: 'device_lost' })
    expect(h.runtime.snapshot()).toMatchObject({ state: 'failed', reason: 'device_lost' })
  })

  it('a finished speech result from a stray voice lease does not end the standalone turn', () => {
    const h = setup()
    h.runtime.start()
    h.emit({ type: 'armed' })
    h.emit(h.release)
    h.state.lease = { source: 'push-to-talk', purpose: 'command', activation: 'explicit', sessionId: 's1' } as never
    h.runtime.onSpeechFinished('s1', { ok: true })
    expect(h.runtime.snapshot().state).toBe('thinking')
  })

  it('the audit names the standalone path', () => {
    const h = setup()
    h.runtime.start()
    h.emit({ type: 'armed' })
    expect(h.deps.audit).toHaveBeenCalledWith('started', { reason: 'standalone' })
  })

  it('without a capture host the renderer path is unchanged (begin goes to the window, a hidden window refuses)', () => {
    const h = setup()
    const noCapture = createVoiceActionsRuntime({ ...h.deps, voice: undefined })
    noCapture.start()
    noCapture.onChordEvent({ type: 'armed' })
    expect(noCapture.snapshot()).toMatchObject({ state: 'failed', reason: 'window_hidden' })
  })
})
