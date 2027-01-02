import { describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import { DEFAULT_VOICE_ACTIONS_SETTINGS } from '@shared/voice-actions-settings'
import { VOICE_ACTIONS_IPC } from '@shared/voice/voice-turn'
import type { InputSessionLease } from '@shared/input-session'
import { InputSessionAuthority } from '../input-session-authority'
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
  keeps: number
  escapeHeld: boolean
  begunWarm: Array<boolean | undefined>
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
    keeps: 0,
    escapeHeld: false,
    begunWarm: [],
    keepArm: () => void (cap.keeps += 1),
    escape: (on) => void (cap.escapeHeld = on),
    arm: () => void (cap.arms += 1),
    disarm: () => void (cap.disarms += 1),
    attach: (sink) => void (cap.sink = sink),
    begin: (turn) => {
      cap.begunWarm.push((turn as { warm?: boolean }).warm)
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
  const order: string[] = []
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
    currentContext: () => ({ authSessionGeneration: 3, contextRevision: 9 }),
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
    parakeet: {
      refreshPresence: vi.fn(async () => true),
      ensure: vi.fn(async () => {}),
      release: vi.fn(async () => {})
    },
    speechBusy: () => false,
    voice: { capture },
    turns: {
      handle: (text, claim) => {
        order.push('handle')
        handled.push({ text, claim })
      }
    },
    revealOwner: () => void order.push('reveal'),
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
  return { runtime, deps, state, authority, activation, capture, sent, notified, handled, order, wiring, emit, release }
}

const SLOT_OWNER = {
  webContentsId: 7,
  frameId: '12:3',
  isTopFrame: true as const,
  authSessionGeneration: 3,
  contextRevision: 9
}
const SLOT_PROBE = {
  source: 'application-probe' as const,
  purpose: 'conversation' as const,
  activation: 'ambient' as const
} as const

/** A real authority, a probe already held, then a standalone voice turn that has taken the slot. */
function listeningVoiceSlot() {
  const h = setup()
  let n = 0
  let notify: (reason: import('@shared/input-session').InputSessionStopReason) => void = () => undefined
  const authority = new InputSessionAuthority({
    now: () => 1_700_000_000_000,
    token: () => (++n).toString(16).padStart(48, '0'),
    onHardStop: (reason) => notify(reason)
  })
  const runtime = createVoiceActionsRuntime({ ...h.deps, authority, currentContext: () => h.deps.currentContext() })
  notify = (reason) => runtime.onHardStop(reason)
  runtime.start()
  expect(authority.start(SLOT_OWNER, SLOT_PROBE).ok).toBe(true)
  const voiceWiring = wiringCalls.at(-2) as VoiceChordWiringDeps
  voiceWiring.onPending?.('start')
  runtime.onChordEvent({ type: 'armed' })
  expect(authority.start(SLOT_OWNER, SLOT_PROBE)).toEqual({ ok: false, reason: 'busy' })
  return { h, runtime, authority }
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
    [
      'a panel lease',
      (h: ReturnType<typeof setup>) =>
        void (h.state.lease = { source: 'click', purpose: 'command', activation: 'explicit' } as never)
    ],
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
    expect(h.capture.begins).toEqual([{ turnId: 'v-1', maxMs: 15_000, warm: false }])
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

  it('a question asked with the window hidden reveals it before the pipeline gets the text; a shown window is left alone', () => {
    const hidden = setup({ visible: false })
    hidden.runtime.start()
    hidden.emit({ type: 'armed' })
    hidden.emit(hidden.release)
    hidden.capture.sink.transcript('v-1', 'what is on my calendar')
    expect(hidden.order).toEqual(['reveal', 'handle'])

    const shown = setup({ visible: true })
    shown.runtime.start()
    shown.emit({ type: 'armed' })
    shown.emit(shown.release)
    shown.capture.sink.transcript('v-1', 'what is on my calendar')
    expect(shown.order).toEqual(['handle'])
  })

  it('reveals only for a claimed turn: a stale transcript reveals nothing', () => {
    const h = setup({ visible: false })
    h.runtime.start()
    h.emit({ type: 'armed' })
    h.emit(h.release)
    h.capture.sink.transcript('other', 'x')
    expect(h.order).toEqual([])
  })

  it('a failing reveal never stops the text from being handled', () => {
    const h = setup({ visible: false })
    ;(h.deps as { revealOwner?: () => void }).revealOwner = () => {
      throw new Error('window gone')
    }
    const runtime = createVoiceActionsRuntime(h.deps)
    runtime.start()
    runtime.onChordEvent({ type: 'armed' })
    runtime.onChordEvent(h.release)
    h.capture.sink.transcript('v-1', 'hello there')
    expect(h.handled.map((x) => x.text)).toEqual(['hello there'])
  })

  it('shutdown and a lost key helper end a live turn as cancelled in the capture host', () => {
    const a = setup()
    a.runtime.start()
    a.emit({ type: 'armed' })
    a.runtime.onHardStop('shutdown')
    expect(a.capture.ends.at(-1)).toEqual({ turnId: 'v-1', cancelled: true })
    expect(a.runtime.snapshot().state).not.toBe('listening')

    const b = setup()
    b.runtime.start()
    b.emit({ type: 'armed' })
    b.emit({ type: 'revoked', cause: 'helper-lost' })
    expect(b.capture.ends.at(-1)).toEqual({ turnId: 'v-1', cancelled: true })
    expect(b.runtime.snapshot()).toMatchObject({ state: 'failed', reason: 'not_ready' })
  })

  it('sign-out ends the capture as cancelled, not just the state', () => {
    const h = setup()
    h.runtime.start()
    h.emit({ type: 'armed' })
    h.runtime.onHardStop('sign-out')
    expect(h.capture.ends.at(-1)).toEqual({ turnId: 'v-1', cancelled: true })
  })

  it('a hold refused after the key-down arm takes the microphone back at once', () => {
    const h = setup()
    h.runtime.start()
    h.wiring().onPending?.('start')
    expect(h.capture.arms).toBe(1)
    h.state.meeting = true // the hold is confirmed, but is refused
    h.emit({ type: 'armed' })
    expect(h.capture.disarms).toBe(1)
    expect(h.capture.begins).toEqual([])
  })

  it('only the party that armed the microphone takes it back', () => {
    const h = setup()
    h.runtime.start()
    // nothing armed by voice: a voice press that never became a hold must not disarm somebody else's arm
    h.wiring().onPending?.('cancel')
    expect(h.capture.disarms).toBe(0)
  })

  it('Escape is held for a latched turn while the Métis window is shown, so the turn can be ended', () => {
    const h = setup({ visible: true })
    h.runtime.start()
    h.emit({ type: 'armed' })
    expect(h.capture.escapeHeld).toBe(true)
    h.emit(h.release)
    h.capture.sink.transcript('v-1', 'x')
    expect(h.capture.escapeHeld).toBe(false)
  })

  it('a voice turn opens the microphone without the warm hold, whatever dictation chose', () => {
    const h = setup()
    h.runtime.start()
    h.emit({ type: 'armed' })
    expect(h.capture.begunWarm).toEqual([false])
  })

  it('a finished voice turn that would end silently says one fixed sentence in a system notice', () => {
    const h = setup()
    h.runtime.notifyOutcome({ kind: 'unsupported' })
    h.runtime.notifyOutcome({ kind: 'ask', delivered: true })
    h.runtime.notifyOutcome({ kind: 'stale' })
    expect(h.notified).toEqual(["Métis can't do that by voice yet."])
  })

  it('keeps the key-down arm alive while the press is pending, and stops when it is confirmed, cancelled or refused', () => {
    vi.useFakeTimers()
    try {
      const a = setup()
      a.runtime.start()
      a.wiring().onPending?.('start')
      vi.advanceTimersByTime(2_500)
      expect(a.capture.keeps).toBe(2)
      expect(a.capture.disarms).toBe(0)
      a.emit({ type: 'armed' }) // confirmed: the turn owns the microphone now
      const kept = a.capture.keeps
      vi.advanceTimersByTime(5_000)
      expect(a.capture.keeps).toBe(kept)

      const b = setup()
      b.runtime.start()
      b.wiring().onPending?.('start')
      b.wiring().onPending?.('cancel')
      const keptB = b.capture.keeps
      vi.advanceTimersByTime(5_000)
      expect(b.capture.keeps).toBe(keptB)

      const c = setup()
      c.runtime.start()
      c.wiring().onPending?.('start')
      c.state.meeting = true
      c.emit({ type: 'armed' }) // refused
      const keptC = c.capture.keeps
      vi.advanceTimersByTime(5_000)
      expect(c.capture.keeps).toBe(keptC)
      expect(c.capture.disarms).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('Escape stays held when the window is shown mid-turn after the turn started hidden, until the turn ends', () => {
    const h = setup({ visible: false })
    h.runtime.start()
    h.emit({ type: 'armed' })
    h.state.visible = true
    h.capture.sink.capturing('v-1') // a new snapshot is pushed with the window now shown
    expect(h.capture.escapeHeld).toBe(true)
    h.emit(h.release)
    h.capture.sink.transcript('v-1', 'x')
    expect(h.capture.escapeHeld).toBe(false)
  })

  it('outcome notices appear only while the window is hidden; a shown window has its own feedback', () => {
    const shown = setup({ visible: true })
    shown.runtime.notifyOutcome({ kind: 'unsupported' })
    expect(shown.notified).toEqual([])
    const hidden = setup({ visible: false })
    hidden.runtime.notifyOutcome({ kind: 'unsupported' })
    expect(hidden.notified).toHaveLength(1)
  })

  it('renews a pending arm at most three times, then takes the microphone back', () => {
    vi.useFakeTimers()
    try {
      const h = setup()
      h.runtime.start()
      h.wiring().onPending?.('start')
      vi.advanceTimersByTime(10_000)
      expect(h.capture.keeps).toBe(3)
      expect(h.capture.disarms).toBe(1)
      // a late cancel does not disarm a second time, and a fresh press can arm again
      h.wiring().onPending?.('cancel')
      expect(h.capture.disarms).toBe(1)
      h.wiring().onPending?.('start')
      expect(h.capture.arms).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('disposing while a press is pending disarms the microphone and stops the renewals', () => {
    vi.useFakeTimers()
    try {
      const h = setup()
      h.runtime.start()
      h.wiring().onPending?.('start')
      vi.advanceTimersByTime(1_000)
      expect(h.capture.keeps).toBe(1)
      h.runtime.dispose()
      expect(h.capture.disarms).toBe(1)
      vi.advanceTimersByTime(10_000)
      expect(h.capture.keeps).toBe(1)
      expect(h.capture.disarms).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a turn revealed from the hidden window still shows its failure notice after the window is visible', () => {
    const h = setup({ visible: false })
    h.runtime.start()
    h.emit({ type: 'armed' })
    h.emit(h.release)
    h.capture.sink.transcript('v-1', 'do something odd')
    h.state.visible = true // the reveal made the window visible before the outcome arrived
    h.runtime.notifyOutcome({ kind: 'unsupported' }, 'v-1')
    expect(h.notified).toEqual(["Métis can't do that by voice yet."])
    // the allowance is for that turn only
    h.runtime.notifyOutcome({ kind: 'unsupported' }, 'v-1')
    expect(h.notified).toHaveLength(1)
  })

  it('every silent-failure outcome of a revealed turn is shown; a spoken question that was delivered is not', () => {
    for (const outcome of [
      { kind: 'unsupported' },
      { kind: 'incomplete', missing: 'title' },
      { kind: 'cancelled' },
      { kind: 'action', result: { status: 'refused', reason: 'not_allowed', actionId: 'x' } },
      { kind: 'action', result: { status: 'failed', actionId: 'x' } },
      { kind: 'action', result: { status: 'uncertain', actionId: 'x' } }
    ] as never[]) {
      const h = setup({ visible: false })
      h.runtime.start()
      h.emit({ type: 'armed' })
      h.emit(h.release)
      h.capture.sink.transcript('v-1', 'something')
      h.state.visible = true
      h.runtime.notifyOutcome(outcome, 'v-1')
      expect(h.notified).toHaveLength(1)
    }
    const ask = setup({ visible: false })
    ask.runtime.start()
    ask.emit({ type: 'armed' })
    ask.emit(ask.release)
    ask.capture.sink.transcript('v-1', 'what is on my calendar')
    ask.state.visible = true
    ask.runtime.notifyOutcome({ kind: 'ask', delivered: true }, 'v-1')
    expect(ask.notified).toEqual([])
  })

  it('an older turn finishing late cannot consume the notice of a newer hidden turn', () => {
    const h = setup({ visible: false })
    h.runtime.start()
    h.emit({ type: 'armed' })
    h.emit(h.release)
    h.capture.sink.transcript('v-1', 'first') // revealed; its action is still running
    h.emit({ type: 'armed' }) // a new hold while the window is still hidden
    h.emit(h.release)
    h.capture.sink.transcript('v-2', 'second') // revealed too
    h.state.visible = true
    h.runtime.notifyOutcome({ kind: 'unsupported' }, 'v-1') // the old action finishes late
    expect(h.notified).toEqual([])
    h.runtime.notifyOutcome({ kind: 'unsupported' }, 'v-2')
    expect(h.notified).toHaveLength(1)
  })

  it('an outcome without a turn id gets the hidden-window rule only', () => {
    const h = setup({ visible: false })
    h.runtime.start()
    h.emit({ type: 'armed' })
    h.emit(h.release)
    h.capture.sink.transcript('v-1', 'x')
    h.state.visible = true
    h.runtime.notifyOutcome({ kind: 'unsupported' })
    expect(h.notified).toEqual([])
  })

  it('a stale reveal does not leak into the next turn: a visible-window turn gets no notice', () => {
    const h = setup({ visible: false })
    h.runtime.start()
    h.emit({ type: 'armed' })
    h.emit(h.release)
    h.capture.sink.transcript('v-1', 'x') // revealed, but its outcome never arrived
    h.state.visible = true
    h.emit({ type: 'armed' }) // the next turn starts with the window shown
    h.runtime.notifyOutcome({ kind: 'unsupported' }, 'v-1')
    expect(h.notified).toEqual([])
  })

  it('without a capture host the renderer path is unchanged (begin goes to the window, a hidden window refuses)', () => {
    const h = setup()
    const noCapture = createVoiceActionsRuntime({ ...h.deps, voice: undefined })
    noCapture.start()
    noCapture.onChordEvent({ type: 'armed' })
    expect(noCapture.snapshot()).toMatchObject({ state: 'failed', reason: 'window_hidden' })
  })

  it('shows the standalone indicator and reveals the parked overlay on an 8x2 Hide hairline', () => {
    const h = setup({ visible: true })
    const runtime = createVoiceActionsRuntime({
      ...h.deps,
      windowShown: () => false
    })
    runtime.start()
    runtime.onChordEvent({ type: 'armed' })
    h.capture.sink.capturing('v-1')
    expect(h.capture.shown.map((s) => s.state)).toContain('starting')
    expect(h.capture.shown.map((s) => s.state)).toContain('listening')
    runtime.onChordEvent(h.release)
    h.capture.sink.transcript('v-1', 'what is on my calendar')
    expect(h.order).toEqual(['reveal', 'handle'])
    runtime.notifyOutcome({ kind: 'unsupported' }, 'v-1')
    expect(h.notified).toEqual(["Métis can't do that by voice yet."])
  })

  it('arms on key-down over a Settings probe and not over a wake lease', () => {
    const h = setup({ visible: true })
    h.state.lease = {
      sessionId: 'a'.repeat(48),
      source: 'application-probe',
      purpose: 'conversation',
      activation: 'ambient'
    } as InputSessionLease
    h.runtime.start()
    h.wiring().onPending?.('start')
    expect(h.capture.arms).toBe(1)
    h.emit({ type: 'armed' })
    expect(h.capture.begins).toHaveLength(1)

    const wake = setup({ visible: true })
    wake.state.lease = {
      sessionId: 'c'.repeat(48),
      source: 'wake',
      purpose: 'conversation',
      activation: 'ambient'
    } as InputSessionLease
    wake.runtime.start()
    wake.wiring().onPending?.('start')
    expect(wake.capture.arms).toBe(0)
  })

  it('holds the mic slot while a standalone voice turn listens, including across a hidden window', () => {
    const s = listeningVoiceSlot()
    s.authority.hardStop('window-hidden')
    expect(s.runtime.snapshot().state).toBe('listening')
    expect(s.authority.start(SLOT_OWNER, SLOT_PROBE)).toEqual({ ok: false, reason: 'busy' })
    s.runtime.onChordEvent({ type: 'released', reason: 'release' })
    expect(s.h.sent.some((m) => m.channel === IPC.inputSessionRevoked)).toBe(true)
    expect(s.authority.start(SLOT_OWNER, SLOT_PROBE).ok).toBe(true)
  })

  it('a hold taken with no lease open goes on past a microphone check of the main window', () => {
    let n = 0
    const authority = new InputSessionAuthority({ token: () => (++n).toString(16).padStart(48, '0') })
    const h = setup()
    const runtime = createVoiceActionsRuntime({ ...h.deps, authority })
    runtime.start()
    runtime.onChordEvent({ type: 'armed' })
    expect(authority.activeLease).not.toBeNull()
    // What the microphone permission check does with the context in force.
    authority.reconcileContext(h.deps.currentContext())
    expect(authority.activeLease).toMatchObject({ purpose: 'command', authSessionGeneration: 3, contextRevision: 9 })
    expect(runtime.snapshot().state).toBe('listening')
  })

  it('takes the slot back in the context a hidden window left behind, so the next check does not end the hold', () => {
    const s = listeningVoiceSlot()
    const moved = { authSessionGeneration: 3, contextRevision: 10 }
    s.h.deps.currentContext = () => moved
    s.authority.hardStop('window-hidden')
    s.authority.reconcileContext(moved)
    expect(s.authority.activeLease).toMatchObject({ purpose: 'command', contextRevision: 10 })
    expect(s.runtime.snapshot().state).toBe('listening')
  })

  it('releases the mic slot when a standalone voice turn is cancelled or the capture fails', () => {
    for (const end of ['escape', 'fail'] as const) {
      const s = listeningVoiceSlot()
      if (end === 'escape') s.h.capture.sink.abandon('escape')
      else s.h.capture.sink.failed('v-1', 'microphone_denied')
      expect(s.authority.start(SLOT_OWNER, SLOT_PROBE).ok).toBe(true)
    }
  })

  it('primes Parakeet model presence at boot so the first hold does not wait for the settings poll', () => {
    const h = setup()
    expect(h.deps.parakeet.refreshPresence).not.toHaveBeenCalled()
    h.runtime.start()
    expect(h.deps.parakeet.refreshPresence).toHaveBeenCalledTimes(1)
    h.runtime.start()
    expect(h.deps.parakeet.refreshPresence).toHaveBeenCalledTimes(1)
  })
})
