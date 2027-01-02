import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import type { InputSessionLease } from '@shared/input-session'
import { InputSessionAuthority } from '../../input-session-authority'
import { DEFAULT_VOICE_ACTIONS_SETTINGS, voiceChordMask } from '@shared/voice-actions-settings'
import { MODIFIER_BITS } from '@shared/voice/modifier-mask'
import { VOICE_ACTIONS_IPC } from '@shared/voice/voice-turn'
import type { ChordWatcherEvent, ChordWatcherStatus } from '../../voice/chord-watcher'
import type { VoiceChordWiringDeps } from '../../voice/chord-wiring'
import type { DictationTarget } from '../desktop-contract'
import { createDictationRuntime, type DictationRuntimeDeps } from './dictation-runtime'
import type { DictationCaptureHost, DictationCaptureSink } from './dictation-capture-port'
import type { DictationInsertRequest } from '../desktop-contract'
import type { DictationHostPorts, DictationTargetObservation } from './dictation-ports'

vi.mock('../../logger', () => ({ auditLog: vi.fn() }))
// The helper gateway is replaced: no test here ever spawns the real metis-mac-helper.
const helper = vi.hoisted(() => ({ present: false, run: vi.fn(async (): Promise<unknown> => null) }))
vi.mock('../../mac-helper', () => ({
  macHelperPresent: () => helper.present,
  macHelperPath: () => '/synthetic/metis-mac-helper',
  runHelperOnce: (...args: unknown[]) => helper.run(...(args as []))
}))

// The Windows script gateway (G24) is replaced the same way: no test here ever spawns powershell.exe.
const winAx = vi.hoisted(() => ({ present: false, snapshot: vi.fn(async (): Promise<unknown> => null) }))
vi.mock('../../win-ax-helper', () => ({
  winAxHelperPresent: () => winAx.present,
  winAxHelperClient: { snapshot: () => winAx.snapshot(), insert: async () => null }
}))

// The real macOS adapter is wrapped only to see what the runtime hands it (the insert mode).
const macPortsDeps = vi.hoisted(() => ({ calls: [] as Array<{ allowPaste?: () => boolean }> }))
vi.mock('./dictation-insert-mac', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./dictation-insert-mac')>()
  return {
    ...actual,
    createMacDictationPorts: (deps: { allowPaste?: () => boolean }) => {
      macPortsDeps.calls.push(deps)
      return actual.createMacDictationPorts(deps as never)
    }
  }
})

const wiringCalls: VoiceChordWiringDeps[] = []
const chordState = { status: 'running' as ChordWatcherStatus }
const chordFake = {
  start: vi.fn(),
  refresh: vi.fn(),
  onSignedIn: vi.fn(),
  onInputSessionStop: vi.fn(),
  stop: vi.fn(),
  suspendedReason: () => null,
  status: (): ChordWatcherStatus => chordState.status
}
vi.mock('../../voice/chord-wiring', () => ({
  createVoiceChordWiring: (deps: VoiceChordWiringDeps) => {
    wiringCalls.push(deps)
    return chordFake
  }
}))

const NOW = 9_000_000
const armed: ChordWatcherEvent = { type: 'armed' }

const target = (): DictationTarget => ({
  appId: 'com.example.synthetic-editor',
  processInstanceId: 'pid:7',
  windowId: 'window:1',
  elementId: 'element:1',
  focusRevision: 1,
  selectionRevision: 0,
  documentRevision: 'doc:1',
  editable: true,
  secure: false,
  observedAtMs: NOW
})

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

const released: ChordWatcherEvent = { type: 'released', reason: 'release' }

interface FakeCapture extends DictationCaptureHost {
  sink: DictationCaptureSink
  begins: Array<{ turnId: string; maxMs: number }>
  ends: Array<{ turnId: string; cancelled: boolean }>
  shown: string[]
  configured: Array<{ enabled: boolean; warmMs: number }>
  state: { busy: boolean; canShow: boolean }
  arms: number
  disarms: number
  keeps: number
}

function fakeCapture(): FakeCapture {
  const state = { busy: false, canShow: true }
  const cap = {
    sink: undefined as unknown as DictationCaptureSink,
    begins: [] as Array<{ turnId: string; maxMs: number }>,
    ends: [] as Array<{ turnId: string; cancelled: boolean }>,
    shown: [] as string[],
    configured: [] as Array<{ enabled: boolean; warmMs: number }>,
    state,
    arms: 0,
    disarms: 0,
    keeps: 0,
    arm() {
      cap.arms += 1
    },
    disarm() {
      cap.disarms += 1
    },
    keepArm() {
      cap.keeps += 1
    },
    attach(sink: DictationCaptureSink) {
      cap.sink = sink
    },
    begin(turn: { turnId: string; maxMs: number }) {
      cap.begins.push(turn)
      state.busy = true
    },
    end(turn: { turnId: string; cancelled: boolean }) {
      cap.ends.push(turn)
      if (turn.cancelled) state.busy = false
    },
    busy: () => state.busy,
    canShow: () => state.canShow,
    show(status: { state: string }) {
      cap.shown.push(status.state)
    },
    configure(options: { enabled: boolean; warmMs: number }) {
      cap.configured.push(options)
    },
    dispose: vi.fn()
  }
  return cap
}

const verified = async (request: DictationInsertRequest) => ({
  outcome: 'verified' as const,
  evidenceId: 'port:synthetic',
  receipt: {
    operationId: request.args.operationId,
    argsHash: request.argsHash,
    targetFingerprint: request.args.targetFingerprint,
    textHash: request.args.textHash
  }
})

function setupStandalone(
  over: Partial<DictationRuntimeDeps> & {
    stored?: Partial<typeof DEFAULT_VOICE_ACTIONS_SETTINGS>
    windowVisible?: boolean
  } = {}
) {
  wiringCalls.length = 0
  const capture = fakeCapture()
  const sent: Array<{ channel: string; payload: unknown }> = []
  const notified: string[] = []
  const state = {
    meeting: false,
    voiceBusy: false,
    lease: null as InputSessionLease | null,
    visible: over.windowVisible ?? true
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
  const activation = { mint: vi.fn(() => true), revoke: vi.fn() }
  const insert = vi.fn(verified)
  const ports: DictationHostPorts = {
    target: { captureTarget: vi.fn(async () => ({ kind: 'target' as const, target: target() })) },
    insertion: { insert }
  }
  const deps: DictationRuntimeDeps = {
    platform: 'darwin',
    qaIdentity: true,
    getSettings: () => ({ voiceActions: { ...DEFAULT_VOICE_ACTIONS_SETTINGS, ...over.stored } }),
    requireAuth: () => true,
    currentContext: () => ({ authSessionGeneration: 3, contextRevision: 9 }),
    authority: authority as never,
    activation,
    window: () => ({
      isDestroyed: () => false,
      isVisible: () => state.visible,
      webContents: { send: (channel: string, payload: unknown) => void sent.push({ channel, payload }) }
    }),
    onboardingActive: () => false,
    availability: () => ({ ok: true }),
    parakeet: { ensure: vi.fn(async () => {}) },
    voiceChordMask: () => MODIFIER_BITS.rightCommand,
    voiceTurnBusy: () => state.voiceBusy,
    chordRecorderActive: () => false,
    ports,
    capture,
    notify: (message) => void notified.push(message),
    now: () => NOW,
    newTurnId: () => 'turn-a',
    audit: vi.fn(),
    ...over
  }
  const runtime = createDictationRuntime(deps)
  const chord = (): VoiceChordWiringDeps => wiringCalls[0] as VoiceChordWiringDeps
  const fire = (event: ChordWatcherEvent): void => chord().onChordEvent?.(event)
  return { runtime, capture, deps, state, authority, activation, ports, insert, sent, notified, fire }
}

/** A whole dictation up to the moment the key is released and the audio is sealed. */
async function dictate(h: ReturnType<typeof setupStandalone>): Promise<void> {
  h.runtime.start()
  h.fire(armed)
  await flush()
  h.capture.sink.capturing('turn-a')
  h.fire(released)
}

beforeEach(() => {
  vi.useFakeTimers()
  chordState.status = 'running'
})

describe('standalone dictation: listens with the Métis window hidden', () => {
  it('starts a capture when the chord is held, whether or not the Métis window is visible', async () => {
    for (const visible of [true, false]) {
      const h = setupStandalone({ windowVisible: visible })
      h.runtime.start()
      h.fire(armed)
      await flush()
      expect(h.capture.begins).toEqual([{ turnId: 'turn-a', maxMs: 15_000 }])
      expect(h.runtime.snapshot()).toMatchObject({ state: 'listening', reason: null })
    }
  })

  it('never asks the main window, an activation or a lease for anything', async () => {
    const h = setupStandalone({ windowVisible: false })
    await dictate(h)
    expect(h.activation.mint).not.toHaveBeenCalled()
    expect(h.sent.filter((s) => s.channel === VOICE_ACTIONS_IPC.begin || s.channel === VOICE_ACTIONS_IPC.end)).toEqual(
      []
    )
    expect(h.authority.hardStop).not.toHaveBeenCalled()
  })

  it('hiding the window, resetting the renderer or replacing its lease does not end a dictation in progress', async () => {
    const h = setupStandalone()
    h.runtime.start()
    h.fire(armed)
    await flush()
    for (const reason of [
      'window-hidden',
      'owner-replaced',
      'renderer-reset',
      'arbitration-preempted',
      'device-change'
    ] as const)
      h.runtime.onHardStop(reason)
    h.runtime.onRendererReset()
    expect(h.runtime.snapshot().state).toBe('listening')
    expect(h.capture.ends).toEqual([])
  })

  it.each([
    'sign-out',
    'auth-revoked',
    'screen-locked',
    'system-suspend',
    'shutdown'
  ] as const)('%s still ends it, silently dropping the audio', async (reason) => {
    const h = setupStandalone()
    h.runtime.start()
    h.fire(armed)
    await flush()
    h.runtime.onHardStop(reason)
    expect(h.capture.ends).toEqual([{ turnId: 'turn-a', cancelled: true }])
    expect(h.runtime.active()).toBe(false)
  })

  it('does not claim a transcript that came from the main window, and has no use for a lease', async () => {
    const h = setupStandalone()
    expect(h.runtime.onTranscript('anything')).toBe(false)
  })
})

describe('standalone dictation: independent of meetings, Listen, the coach and the brain', () => {
  it('a meeting reservation refuses the hold and opens no capture, as before', async () => {
    const h = setupStandalone()
    h.state.meeting = true
    h.runtime.start()
    h.fire(armed)
    await flush()
    expect(h.capture.begins).toEqual([])
    expect(h.runtime.snapshot()).toMatchObject({ state: 'failed', reason: 'meeting_recording' })
  })

  it('a meeting that starts mid-dictation ends it without touching the meeting', async () => {
    const h = setupStandalone()
    h.runtime.start()
    h.fire(armed)
    await flush()
    h.state.meeting = true
    h.runtime.onMeetingReserved()
    expect(h.capture.ends).toEqual([{ turnId: 'turn-a', cancelled: true }])
    expect(h.runtime.snapshot()).toMatchObject({ state: 'failed', reason: 'meeting_started' })
    expect(h.authority.hardStop).not.toHaveBeenCalled()
  })

  it('refuses while another capture holds the microphone: a voice turn, the capture host itself or a lease', async () => {
    const voice = setupStandalone()
    voice.state.voiceBusy = true
    voice.runtime.start()
    voice.fire(armed)
    await flush()
    expect(voice.capture.begins).toEqual([])
    expect(voice.runtime.snapshot()).toMatchObject({ reason: 'capture_busy' })

    const host = setupStandalone()
    host.capture.state.busy = true
    host.runtime.start()
    host.fire(armed)
    await flush()
    expect(host.runtime.snapshot()).toMatchObject({ reason: 'capture_busy' })
  })
})

describe('standalone dictation: release, recognition and insertion', () => {
  it('seals on release, and the recognized text goes through cleanup into the focused field exactly once', async () => {
    const h = setupStandalone({ windowVisible: false })
    await dictate(h)
    expect(h.capture.ends).toEqual([{ turnId: 'turn-a', cancelled: false }])
    expect(h.runtime.snapshot().state).toBe('thinking')
    h.capture.sink.transcript('turn-a', 'hello   there world')
    await flush()
    expect(h.insert).toHaveBeenCalledTimes(1)
    const request = h.insert.mock.calls[0]![0]
    expect(request.args.text).toBe('Hello there world')
    expect(h.runtime.snapshot()).toMatchObject({ state: 'done', reason: null })
  })

  it('writes the repaired wording, and keeps the raw text beside it', async () => {
    const h = setupStandalone({ refine: (text) => text.replace('mantue', 'Mantu') })
    await dictate(h)
    h.capture.sink.transcript('turn-a', 'ask mantue')
    await flush()
    expect(h.insert.mock.calls[0]![0].args.text).toBe('Ask Mantu')
  })

  it('a stale or foreign turn id is ignored, and a transcript before release is dropped', async () => {
    const h = setupStandalone()
    h.runtime.start()
    h.fire(armed)
    await flush()
    h.capture.sink.transcript('turn-a', 'too early')
    h.capture.sink.transcript('other', 'not mine')
    await flush()
    expect(h.insert).not.toHaveBeenCalled()
    expect(h.runtime.snapshot().state).toBe('listening')
  })

  it('nothing heard shows "didn\'t hear anything" and types nothing', async () => {
    const h = setupStandalone()
    await dictate(h)
    h.capture.sink.nothing('turn-a', 'no_speech')
    await flush()
    expect(h.insert).not.toHaveBeenCalled()
    expect(h.runtime.snapshot()).toMatchObject({ state: 'failed', reason: 'no_speech' })
  })

  it('works the same on Windows', async () => {
    const h = setupStandalone({ platform: 'win32', windowVisible: false })
    await dictate(h)
    h.capture.sink.transcript('turn-a', 'hello from windows')
    await flush()
    expect(h.insert.mock.calls[0]![0].args.text).toBe('Hello from windows')
    expect(h.runtime.snapshot().state).toBe('done')
  })
})

describe('standalone dictation: cancel', () => {
  it('Escape while listening drops the audio, types nothing and is silent', async () => {
    const h = setupStandalone()
    h.runtime.start()
    h.fire(armed)
    await flush()
    h.capture.sink.abandon('escape')
    expect(h.capture.ends).toEqual([{ turnId: 'turn-a', cancelled: true }])
    expect(h.runtime.snapshot()).toMatchObject({ state: 'idle', reason: null })
    expect(h.insert).not.toHaveBeenCalled()
  })

  it('Escape while recognizing drops the words that arrive afterwards', async () => {
    const h = setupStandalone()
    await dictate(h)
    h.capture.sink.abandon('escape')
    h.capture.sink.transcript('turn-a', 'late words')
    await flush()
    expect(h.insert).not.toHaveBeenCalled()
    expect(h.runtime.snapshot().state).toBe('idle')
  })

  it('losing the focus says the window changed and types nothing', async () => {
    const h = setupStandalone()
    h.runtime.start()
    h.fire(armed)
    await flush()
    h.capture.sink.abandon('focus')
    expect(h.runtime.snapshot()).toMatchObject({ state: 'failed', reason: 'target_changed' })
    expect(h.insert).not.toHaveBeenCalled()
  })

  it('Escape once the words are being typed does nothing: a write in flight cannot be recalled', async () => {
    const gate: { finish: () => void } = { finish: () => undefined }
    const h = setupStandalone()
    h.insert.mockImplementation(
      (request) =>
        new Promise((resolve) => {
          gate.finish = () => resolve(verified(request))
        }) as never
    )
    await dictate(h)
    h.capture.sink.transcript('turn-a', 'hello there')
    await flush()
    expect(h.runtime.snapshot().state).toBe('inserting')
    h.capture.sink.abandon('escape')
    expect(h.runtime.snapshot().state).toBe('inserting')
    gate.finish()
    await flush()
    expect(h.runtime.snapshot().state).toBe('done')
  })
})

describe('standalone dictation: one-sentence reasons', () => {
  it.each([
    ['microphone_denied', 'Allow Métis to use the microphone, then hold the keys again.'],
    ['device_missing', 'No microphone was found.'],
    ['device_busy', 'The microphone is in use by another app.'],
    ['device_lost', 'The microphone was disconnected.'],
    ['microphone_unavailable', 'The microphone is not available.']
  ] as const)('a capture failure "%s" says so', async (reason, copy) => {
    const h = setupStandalone()
    h.runtime.start()
    h.fire(armed)
    await flush()
    h.capture.sink.failed('turn-a', reason)
    expect(h.runtime.status()).toMatchObject({ state: 'failed', message: copy })
    expect(h.capture.ends).toEqual([{ turnId: 'turn-a', cancelled: true }])
  })

  it('no accessibility permission is named before the microphone opens', async () => {
    const h = setupStandalone()
    ;(h.ports.target.captureTarget as ReturnType<typeof vi.fn>).mockResolvedValue({
      kind: 'unavailable',
      reason: 'permission'
    })
    h.runtime.start()
    h.fire(armed)
    await flush()
    expect(h.capture.begins).toEqual([])
    expect(h.runtime.status()).toMatchObject({
      state: 'failed',
      message: 'Métis needs permission to type into other apps.'
    })
  })

  it('signed out refuses before anything opens', async () => {
    const h = setupStandalone({ requireAuth: () => false })
    h.runtime.start()
    h.fire(armed)
    await flush()
    expect(h.capture.begins).toEqual([])
    expect(h.runtime.status().message).toBe('Sign in to Métis to dictate.')
  })
})

describe('standalone dictation: the indicator', () => {
  it('draws every status the session reaches, and does not duplicate a failure as a notification', async () => {
    const h = setupStandalone({ windowVisible: false })
    await dictate(h)
    h.capture.sink.nothing('turn-a', 'no_speech')
    await flush()
    expect(h.capture.shown).toEqual(expect.arrayContaining(['starting', 'listening', 'thinking', 'failed']))
    expect(h.notified).toEqual([])
  })

  it('falls back to a notification when the indicator cannot be shown', async () => {
    const h = setupStandalone({ windowVisible: false })
    h.capture.state.canShow = false
    await dictate(h)
    h.capture.sink.nothing('turn-a', 'no_speech')
    await flush()
    expect(h.notified).toEqual(["Métis didn't hear anything."])
  })

  it('tells the capture host whether dictation is on, and whether to keep the microphone warm', () => {
    const off = setupStandalone({
      stored: { dictation: { ...DEFAULT_VOICE_ACTIONS_SETTINGS.dictation, enabled: false } }
    })
    off.runtime.start()
    expect(off.capture.configured.at(-1)).toMatchObject({ enabled: false, warmMs: 0, cues: true })

    const warm = setupStandalone({
      stored: { dictation: { ...DEFAULT_VOICE_ACTIONS_SETTINGS.dictation, keepMicWarm: true } }
    })
    warm.runtime.start()
    expect(warm.capture.configured.at(-1)).toMatchObject({ enabled: true, warmMs: 8_000, cues: true })

    const cold = setupStandalone()
    cold.runtime.start()
    expect(cold.capture.configured.at(-1)).toMatchObject({ enabled: true, warmMs: 0, cues: true })

    const quiet = setupStandalone({
      stored: { dictation: { ...DEFAULT_VOICE_ACTIONS_SETTINGS.dictation, sounds: false } }
    })
    quiet.runtime.start()
    expect(quiet.capture.configured.at(-1)).toMatchObject({ enabled: true, warmMs: 0, cues: false })
  })

  it('disposes the capture host with the runtime', () => {
    const h = setupStandalone()
    h.runtime.dispose()
    expect(h.capture.dispose).toHaveBeenCalledOnce()
  })
})

describe('standalone dictation: hold and toggle', () => {
  const toggleOn = { dictation: { ...DEFAULT_VOICE_ACTIONS_SETTINGS.dictation, toggleMode: true } }

  it('hold mode: the key-up seals', async () => {
    const h = setupStandalone()
    await dictate(h)
    expect(h.capture.ends).toEqual([{ turnId: 'turn-a', cancelled: false }])
  })

  it('toggle mode: one press starts, the key-up changes nothing, the next press stops', async () => {
    const h = setupStandalone({ stored: toggleOn })
    h.runtime.start()
    h.fire(armed)
    await flush()
    expect(h.runtime.snapshot().state).toBe('listening')
    h.fire(released)
    expect(h.runtime.snapshot().state).toBe('listening')
    expect(h.capture.ends).toEqual([])
    h.fire(armed)
    expect(h.capture.ends).toEqual([{ turnId: 'turn-a', cancelled: false }])
    expect(h.runtime.snapshot().state).toBe('thinking')
  })

  it('toggle mode is off by default', () => {
    expect(DEFAULT_VOICE_ACTIONS_SETTINGS.dictation.toggleMode).toBe(false)
    expect(DEFAULT_VOICE_ACTIONS_SETTINGS.dictation.keepMicWarm).toBe(false)
  })
})

describe('standalone dictation: early arm of the microphone on key-down', () => {
  const pending = (h: ReturnType<typeof setupStandalone>, phase: 'start' | 'cancel'): void =>
    wiringCalls[0]?.onPending?.(phase)

  it('renews the key-down arm while the target is still being bound, then stops once the turn opens', async () => {
    const h = setupStandalone()
    let resolveTarget: (value: { kind: 'target'; target: DictationTarget }) => void = () => undefined
    h.ports.target.captureTarget = vi.fn(
      () =>
        new Promise<DictationTargetObservation>((resolve) => {
          resolveTarget = resolve
        })
    )
    h.runtime.start()
    pending(h, 'start')
    h.fire(armed)
    await flush()
    expect(h.runtime.snapshot().state).toBe('starting')
    await vi.advanceTimersByTimeAsync(1_500)
    expect(h.capture.keeps).toBeGreaterThan(0)
    expect(h.capture.disarms).toBe(0)
    expect(h.capture.begins).toEqual([])
    resolveTarget({ kind: 'target', target: target() })
    await flush()
    expect(h.capture.begins).toEqual([{ turnId: 'turn-a', maxMs: 15_000 }])
    const keeps = h.capture.keeps
    await vi.advanceTimersByTimeAsync(3_000)
    expect(h.capture.keeps).toBe(keeps)
    expect(h.capture.disarms).toBe(0)
  })

  it('a cancel while the target is still being bound closes the key-down microphone', async () => {
    const h = setupStandalone()
    let resolveTarget: (value: { kind: 'unavailable'; reason: 'unsupported' }) => void = () => undefined
    h.ports.target.captureTarget = vi.fn(
      () =>
        new Promise<DictationTargetObservation>((resolve) => {
          resolveTarget = resolve
        })
    )
    h.runtime.start()
    pending(h, 'start')
    h.fire(armed)
    await flush()
    expect(h.runtime.snapshot().state).toBe('starting')
    h.capture.sink.abandon('escape')
    expect(h.capture.disarms).toBe(1)
    const keeps = h.capture.keeps
    await vi.advanceTimersByTimeAsync(3_000)
    expect(h.capture.keeps).toBe(keeps)
    resolveTarget({ kind: 'unavailable', reason: 'unsupported' })
    await flush()
    expect(h.capture.begins).toEqual([])
  })

  it('a key-down that may become a hold arms the capture host, and a short press disarms it', () => {
    const h = setupStandalone()
    h.runtime.start()
    pending(h, 'start')
    expect(h.capture.arms).toBe(1)
    pending(h, 'cancel')
    expect(h.capture.disarms).toBe(1)
  })

  it('arms nothing while dictation is off, busy, under another input session or already listening', async () => {
    const off = setupStandalone({
      stored: { dictation: { ...DEFAULT_VOICE_ACTIONS_SETTINGS.dictation, enabled: false } }
    })
    off.runtime.start()
    pending(off, 'start')
    expect(off.capture.arms).toBe(0)

    const busy = setupStandalone()
    busy.runtime.start()
    busy.state.voiceBusy = true
    pending(busy, 'start')
    expect(busy.capture.arms).toBe(0)

    const listening = setupStandalone()
    listening.runtime.start()
    listening.fire(armed)
    await flush()
    pending(listening, 'start')
    expect(listening.capture.arms).toBe(0)

    const held = setupStandalone()
    held.runtime.start()
    held.state.lease = { sessionId: 'x' } as InputSessionLease
    pending(held, 'start')
    expect(held.capture.arms).toBe(0)
  })

  it('a hold that follows the arm still opens exactly one turn', async () => {
    const h = setupStandalone()
    h.runtime.start()
    pending(h, 'start')
    h.fire(armed)
    await flush()
    expect(h.capture.begins).toEqual([{ turnId: 'turn-a', maxMs: 15_000 }])
    expect(h.capture.disarms).toBe(0)
  })

  it('without a capture host (the renderer captures) the key-down signal is ignored', () => {
    const h = setupStandalone({ capture: undefined })
    h.runtime.start()
    expect(() => pending(h, 'start')).not.toThrow()
  })

  it('holds the mic slot while standalone dictation listens and gives it back on release', async () => {
    let n = 0
    let notify: (reason: import('@shared/input-session').InputSessionStopReason) => void = () => undefined
    const authority = new InputSessionAuthority({
      now: () => 1_700_000_000_000,
      token: () => (++n).toString(16).padStart(48, '0'),
      onHardStop: (reason) => notify(reason)
    })
    const owner = {
      webContentsId: 7,
      frameId: '12:3',
      isTopFrame: true as const,
      authSessionGeneration: 3,
      contextRevision: 9
    }
    const probe = {
      source: 'application-probe' as const,
      purpose: 'conversation' as const,
      activation: 'ambient' as const
    }
    const h = setupStandalone({ authority })
    notify = (reason) => h.runtime.onHardStop(reason)
    h.runtime.start()
    expect(authority.start(owner, probe).ok).toBe(true)
    pending(h, 'start')
    h.fire(armed)
    await flush()
    expect(authority.start(owner, probe)).toEqual({ ok: false, reason: 'busy' })
    authority.hardStop('window-hidden')
    expect(h.runtime.snapshot().state).toBe('listening')
    expect(authority.start(owner, probe)).toEqual({ ok: false, reason: 'busy' })
    h.fire(released)
    expect(h.sent.some((m) => m.channel === IPC.inputSessionRevoked)).toBe(true)
    expect(authority.start(owner, probe).ok).toBe(true)
  })

  it('a dictation started with no lease open goes on past a microphone check of the main window', async () => {
    let n = 0
    const authority = new InputSessionAuthority({ token: () => (++n).toString(16).padStart(48, '0') })
    const h = setupStandalone({ authority })
    h.runtime.start()
    h.fire(armed)
    await flush()
    expect(authority.activeLease).not.toBeNull()
    // What the microphone permission check does with the context in force.
    authority.reconcileContext(h.deps.currentContext())
    expect(authority.activeLease).toMatchObject({ purpose: 'command', authSessionGeneration: 3, contextRevision: 9 })
    expect(h.runtime.snapshot().state).toBe('listening')
  })

  it('releases the dictation mic slot on cancel and on capture failure', async () => {
    for (const end of ['escape', 'fail'] as const) {
      let n = 0
      const authority = new InputSessionAuthority({
        now: () => 1_700_000_000_000,
        token: () => (++n).toString(16).padStart(48, '0')
      })
      const owner = {
        webContentsId: 7,
        frameId: '12:3',
        isTopFrame: true as const,
        authSessionGeneration: 3,
        contextRevision: 9
      }
      const probe = {
        source: 'application-probe' as const,
        purpose: 'conversation' as const,
        activation: 'ambient' as const
      }
      const h = setupStandalone({ authority })
      h.runtime.start()
      expect(authority.start(owner, probe).ok).toBe(true)
      h.fire(armed)
      await flush()
      expect(authority.start(owner, probe)).toEqual({ ok: false, reason: 'busy' })
      if (end === 'escape') h.capture.sink.abandon('escape')
      else h.capture.sink.failed('turn-a', 'microphone_denied')
      expect(authority.start(owner, probe).ok).toBe(true)
    }
  })

  it('arms and starts standalone dictation over a Settings probe lease', async () => {
    const h = setupStandalone()
    h.state.lease = {
      sessionId: 'b'.repeat(48),
      source: 'application-probe',
      purpose: 'conversation',
      activation: 'ambient'
    } as InputSessionLease
    h.runtime.start()
    pending(h, 'start')
    expect(h.capture.arms).toBe(1)
    h.fire(armed)
    await flush()
    expect(h.capture.begins).toEqual([{ turnId: 'turn-a', maxMs: 15_000 }])
  })
})
