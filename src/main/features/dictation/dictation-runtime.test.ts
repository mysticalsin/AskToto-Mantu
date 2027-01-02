import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { InputSessionLease } from '@shared/input-session'
import { DEFAULT_VOICE_ACTIONS_SETTINGS, voiceChordMask } from '@shared/voice-actions-settings'
import { MODIFIER_BITS } from '@shared/voice/modifier-mask'
import { VOICE_ACTIONS_IPC } from '@shared/voice/voice-turn'
import type { ChordWatcherEvent, ChordWatcherStatus } from '../../voice/chord-watcher'
import type { VoiceChordWiringDeps } from '../../voice/chord-wiring'
import type { DictationTarget } from '../desktop-contract'
import { DICTATION_STATUS_IPC, DictationStatusSchema } from '@shared/dictation-status'
import { DICTATION_REASON_COPY } from './dictation-status'
import { createDictationRuntime, type DictationRuntimeDeps } from './dictation-runtime'
import { bootstrapDictationAssist } from '../../lifecycle/dictation-assist-wiring'
import { installDictationAssist } from './dictation-assist-registry'
import type { DictationCaptureHost, DictationCaptureSink } from './dictation-capture-port'
import type { DictationHostPorts } from './dictation-ports'

vi.mock('../../logger', () => ({ auditLog: vi.fn() }))
vi.mock('../../lifecycle/command-speech-wiring', () => ({ transcribeCommandSpeech: vi.fn() }))
// The helper gateway is replaced: no test here ever spawns the real metis-mac-helper.
const helper = vi.hoisted(() => ({ present: false, run: vi.fn(async (): Promise<unknown> => null) }))
vi.mock('../../mac-helper', () => ({
  macHelperPresent: () => helper.present,
  macHelperPath: () => '/synthetic/metis-mac-helper',
  runHelperOnce: (...args: unknown[]) => helper.run(...(args as []))
}))

// The Windows script gateway (G24) is replaced the same way: no test here ever spawns powershell.exe.
const winAx = vi.hoisted(() => ({
  present: false,
  snapshot: vi.fn(async (): Promise<unknown> => null),
  warm: vi.fn(),
  release: vi.fn(),
  stop: vi.fn()
}))
vi.mock('../../win-ax-helper', () => ({
  winAxHelperPresent: () => winAx.present,
  winAxHelperClient: { snapshot: () => winAx.snapshot(), insert: async () => null },
  warmWinAxHelper: () => winAx.warm(),
  releaseWinAxHelper: () => winAx.release(),
  stopWinAxHelper: () => winAx.stop()
}))

// The real macOS adapter is wrapped only to see what the runtime hands it (the insert mode).
const macPortsDeps = vi.hoisted(() => ({
  calls: [] as Array<{ allowPaste?: () => boolean; pasteApps?: () => readonly string[] }>
}))
vi.mock('./dictation-insert-mac', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./dictation-insert-mac')>()
  return {
    ...actual,
    createMacDictationPorts: (deps: { allowPaste?: () => boolean; pasteApps?: () => readonly string[] }) => {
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
const SESSION = 'c'.repeat(48)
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

const lease = (purpose: InputSessionLease['purpose'], sessionId = SESSION): InputSessionLease =>
  ({
    sessionId,
    source: 'push-to-talk',
    purpose,
    activation: 'explicit',
    authSessionGeneration: 1,
    contextRevision: 1,
    revision: 1,
    startedAt: 1,
    actionAuthority: false
  }) as InputSessionLease

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

function setup(over: Partial<DictationRuntimeDeps> & { stored?: Partial<typeof DEFAULT_VOICE_ACTIONS_SETTINGS> } = {}) {
  wiringCalls.length = 0
  for (const fn of [
    chordFake.start,
    chordFake.refresh,
    chordFake.onSignedIn,
    chordFake.onInputSessionStop,
    chordFake.stop
  ])
    fn.mockClear()
  const sent: Array<{ channel: string; payload: unknown }> = []
  const statusSent: Array<{ channel: string; payload: unknown }> = []
  const state = { lease: null as InputSessionLease | null, meeting: false, voiceBusy: false, recorder: false }
  const authority = {
    get activeLease() {
      return state.lease
    },
    get hasMeetingReservation() {
      return state.meeting
    },
    hardStop: vi.fn(() => {
      state.lease = null
    })
  }
  const activation = { mint: vi.fn(() => true), revoke: vi.fn() }
  const ports: DictationHostPorts = {
    target: { captureTarget: vi.fn(async () => ({ kind: 'target' as const, target: target() })) },
    insertion: { insert: vi.fn(async () => ({ outcome: 'unsupported' as const })) }
  }
  const deps: DictationRuntimeDeps = {
    platform: 'darwin',
    qaIdentity: true,
    getSettings: () => ({ voiceActions: { ...DEFAULT_VOICE_ACTIONS_SETTINGS, ...over.stored } }),
    requireAuth: () => true,
    currentContext: () => ({ authSessionGeneration: 1, contextRevision: 1 }),
    authority: authority as never,
    activation,
    window: () => ({
      isDestroyed: () => false,
      isVisible: () => true,
      webContents: {
        send: (channel: string, payload: unknown) =>
          void (channel === DICTATION_STATUS_IPC.state ? statusSent : sent).push({ channel, payload })
      }
    }),
    onboardingActive: () => false,
    availability: () => ({ ok: true }),
    parakeet: { ensure: vi.fn(async () => {}) },
    voiceChordMask: () => MODIFIER_BITS.rightCommand,
    voiceTurnBusy: () => state.voiceBusy,
    chordRecorderActive: () => state.recorder,
    ports,
    now: () => NOW,
    newTurnId: () => 'turn-a',
    audit: vi.fn(),
    ...over
  }
  const runtime = createDictationRuntime(deps)
  const wiring = (): VoiceChordWiringDeps => wiringCalls[0] as VoiceChordWiringDeps
  return { runtime, deps, state, authority, activation, ports, sent, statusSent, wiring }
}

beforeEach(() => {
  vi.useFakeTimers()
  chordState.status = 'running'
  macPortsDeps.calls.length = 0
})

describe('dictation runtime: a second chord on its own supervised watcher (G22)', () => {
  it('ships ON in QA and release builds, an explicit choice wins', () => {
    expect(setup({ qaIdentity: true }).wiring().enabled()).toBe(true)
    expect(setup({ qaIdentity: false }).wiring().enabled()).toBe(true)
    const on = { ...DEFAULT_VOICE_ACTIONS_SETTINGS.dictation, enabled: true }
    expect(
      setup({ qaIdentity: false, stored: { dictation: on } })
        .wiring()
        .enabled()
    ).toBe(true)
    const off = { ...DEFAULT_VOICE_ACTIONS_SETTINGS.dictation, enabled: false }
    expect(
      setup({ qaIdentity: true, stored: { dictation: off } })
        .wiring()
        .enabled()
    ).toBe(false)
  })

  it('listens for Control+Fn on macOS with the double-tap latch, and the PROPOSED Windows chord on Windows', () => {
    const mac = setup()
    expect(mac.wiring().chordMask?.()).toBe(MODIFIER_BITS.leftControl | MODIFIER_BITS.fn)
    expect(mac.wiring().latchEnabled?.()).toBe(true)
    expect(mac.wiring().platform).toBe('darwin')
    const win = setup({ platform: 'win32' })
    expect(win.wiring().chordMask?.()).toBe(MODIFIER_BITS.leftControl | MODIFIER_BITS.leftAlt)
  })

  it('is disabled, with no helper, when its chord equals the voice hold chord', () => {
    const same = setup({ voiceChordMask: () => voiceChordMask(['leftControl', 'fn']) })
    expect(same.wiring().enabled()).toBe(false)
  })

  it('shares the gates of the voice watcher: a meeting, onboarding and the chord recorder block a hold', () => {
    const h = setup()
    expect(h.wiring().meetingReserved()).toBe(false)
    h.state.meeting = true
    expect(h.wiring().meetingReserved()).toBe(true)
    expect(h.wiring().chordRecorderActive?.()).toBe(false)
    h.state.recorder = true
    expect(h.wiring().chordRecorderActive?.()).toBe(true)
  })

  it('start() starts the watcher and the session', () => {
    const h = setup()
    h.runtime.start()
    expect(chordFake.start).toHaveBeenCalledOnce()
    expect(h.runtime.snapshot().state).toBe('idle')
  })
})

describe('dictation runtime: a held chord opens a dictation capture, never a voice turn (G22)', () => {
  it('invalidates current playback before the dictation begin reaches the renderer', async () => {
    const order: string[] = []
    const h = setup({
      onBegin: () => order.push('silence'),
      window: () => ({
        isDestroyed: () => false,
        isVisible: () => true,
        webContents: {
          send(channel: string) {
            if (channel === VOICE_ACTIONS_IPC.begin) order.push('begin')
          }
        }
      })
    })
    h.runtime.start()
    h.wiring().onChordEvent?.(armed)
    await flush()

    expect(order).toEqual(['silence', 'begin'])
  })

  it('binds the target, mints a dictation activation and asks the renderer for a dictation-purpose capture', async () => {
    const h = setup()
    h.runtime.start()
    h.wiring().onChordEvent?.(armed)
    await flush()
    expect(h.activation.mint).toHaveBeenCalledOnce()
    expect(h.sent).toEqual([
      { channel: VOICE_ACTIONS_IPC.begin, payload: { turnId: 'turn-a', maxMs: 15_000, purpose: 'dictation' } }
    ])
    expect(h.runtime.active()).toBe(true)
  })

  it('without a native port (any platform but macOS) a hold is refused as unsupported and opens nothing', async () => {
    const h = setup({ ports: undefined, platform: 'win32' })
    h.runtime.start()
    h.wiring().onChordEvent?.(armed)
    await flush()
    expect(h.sent).toEqual([])
    expect(h.activation.mint).not.toHaveBeenCalled()
    expect(h.runtime.snapshot()).toMatchObject({ state: 'failed', reason: 'target_unsupported' })
  })

  it('on macOS the default ports are the Accessibility adapter (G23): no helper is unsupported, a focused field binds', async () => {
    helper.present = false
    const missing = setup({ ports: undefined, platform: 'darwin' })
    missing.runtime.start()
    missing.wiring().onChordEvent?.(armed)
    await flush()
    expect(missing.runtime.snapshot()).toMatchObject({ state: 'failed', reason: 'target_unsupported' })
    expect(helper.run).not.toHaveBeenCalled()

    helper.present = true
    const focused = JSON.stringify({
      status: 'ok',
      pid: 4242,
      bundleId: 'com.example.synthetic-editor',
      processStartMs: 1,
      windowId: 'wsynthetic01',
      role: 'AXTextArea',
      subrole: null,
      token: 'tok0123456789abcdef',
      secure: false,
      editable: true,
      terminal: false,
      valueHash: 'a'.repeat(64),
      valueLength: 3,
      valueTooLarge: false,
      selection: { location: 3, length: 0 }
    })
    helper.run.mockImplementation(async (...args: unknown[]) => (args[1] as (stdout: string) => unknown)(focused))
    const bound = setup({ ports: undefined, platform: 'darwin' })
    bound.runtime.start()
    bound.wiring().onChordEvent?.(armed)
    await flush()
    expect(helper.run).toHaveBeenCalledTimes(1)
    expect(bound.runtime.snapshot().state).toBe('listening')
    helper.present = false
    helper.run.mockReset()
  })

  it('on Windows the default ports are the UI Automation adapter (G24): no script is unsupported, a focused field binds', async () => {
    winAx.present = false
    const missing = setup({ ports: undefined, platform: 'win32' })
    missing.runtime.start()
    missing.wiring().onChordEvent?.(armed)
    await flush()
    expect(missing.runtime.snapshot()).toMatchObject({ state: 'failed', reason: 'target_unsupported' })
    expect(winAx.snapshot).not.toHaveBeenCalled()

    winAx.present = true
    winAx.snapshot.mockResolvedValue({
      status: 'ok',
      pid: 5150,
      bundleId: 'win:synthetic-editor',
      processStartMs: 1,
      windowId: 'w263950',
      role: 'Edit',
      subrole: null,
      token: '42.263950.4.1',
      secure: false,
      editable: true,
      terminal: false,
      valueHash: 'a'.repeat(64),
      valueLength: 3,
      valueTooLarge: false,
      selection: { location: 3, length: 0 }
    })
    const bound = setup({ ports: undefined, platform: 'win32' })
    bound.runtime.start()
    bound.wiring().onChordEvent?.(armed)
    await flush()
    expect(winAx.snapshot).toHaveBeenCalledTimes(1)
    expect(bound.runtime.snapshot().state).toBe('listening')
    winAx.present = false
    winAx.snapshot.mockReset()
  })

  it('on Windows the persistent insertion helper starts with the watcher, only while dictation is on, and stops on dispose', () => {
    winAx.warm.mockClear()
    winAx.stop.mockClear()
    const on = setup({ ports: undefined, platform: 'win32' })
    on.runtime.start()
    expect(winAx.warm).toHaveBeenCalledTimes(1)
    on.runtime.refresh()
    expect(winAx.warm).toHaveBeenCalledTimes(2)
    on.runtime.dispose()
    expect(winAx.stop).toHaveBeenCalledTimes(1)
    winAx.warm.mockClear()
    const off = setup({
      ports: undefined,
      platform: 'win32',
      qaIdentity: false,
      stored: { dictation: { ...DEFAULT_VOICE_ACTIONS_SETTINGS.dictation, enabled: false } }
    })
    off.runtime.start()
    expect(winAx.warm).not.toHaveBeenCalled()
    const mac = setup({ ports: undefined, platform: 'darwin' })
    mac.runtime.start()
    mac.runtime.dispose()
    expect(winAx.warm).not.toHaveBeenCalled()
    expect(winAx.stop).toHaveBeenCalledTimes(1)
  })

  it('on Windows the insertion helper is released for a meeting and warmed 8 s after its end', () => {
    winAx.warm.mockClear()
    winAx.release.mockClear()
    const h = setup({ ports: undefined, platform: 'win32' })
    h.runtime.start()
    h.state.meeting = true
    h.runtime.onMeetingReserved()
    expect(winAx.release).toHaveBeenCalledTimes(1)
    // A settings change during the meeting does not bring it back.
    h.runtime.refresh()
    expect(winAx.warm).toHaveBeenCalledTimes(1)
    h.state.meeting = false
    h.runtime.onMeetingReleased()
    // Nor does one just after it: the last words and the save come first.
    h.runtime.refresh()
    vi.advanceTimersByTime(7_999)
    expect(winAx.warm).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(winAx.warm).toHaveBeenCalledTimes(2)
  })

  it.each([
    'another meeting',
    'the app quitting',
    'dispose'
  ] as const)('on Windows no warm-up follows a meeting when %s comes within the 8 s', (next) => {
    const h = setup({ ports: undefined, platform: 'win32' })
    h.runtime.onMeetingReserved()
    h.runtime.onMeetingReleased()
    winAx.warm.mockClear()
    if (next === 'another meeting') {
      h.state.meeting = true
      h.runtime.onMeetingReserved()
    } else if (next === 'the app quitting') h.runtime.onHardStop('shutdown')
    else h.runtime.dispose()
    vi.advanceTimersByTime(8_000)
    expect(winAx.warm).not.toHaveBeenCalled()
  })

  it('no insertion helper is warmed after a meeting with dictation off, or touched off Windows', () => {
    winAx.warm.mockClear()
    winAx.release.mockClear()
    const off = setup({
      ports: undefined,
      platform: 'win32',
      stored: { dictation: { ...DEFAULT_VOICE_ACTIONS_SETTINGS.dictation, enabled: false } }
    })
    off.runtime.onMeetingReserved()
    off.runtime.onMeetingReleased()
    vi.advanceTimersByTime(8_000)
    expect(winAx.warm).not.toHaveBeenCalled()
    winAx.release.mockClear()
    const mac = setup({ ports: undefined, platform: 'darwin' })
    mac.runtime.onMeetingReserved()
    mac.runtime.onMeetingReleased()
    vi.advanceTimersByTime(8_000)
    expect(winAx.release).not.toHaveBeenCalled()
    expect(winAx.warm).not.toHaveBeenCalled()
  })

  it('is refused while a meeting records and nothing is captured', async () => {
    const h = setup()
    h.runtime.start()
    h.state.meeting = true
    h.wiring().onChordEvent?.(armed)
    await flush()
    expect(h.sent).toEqual([])
    expect(h.ports.target.captureTarget).not.toHaveBeenCalled()
    expect(h.runtime.snapshot()).toMatchObject({ reason: 'meeting_recording' })
  })

  it('is refused while any other capture holds the microphone, or a voice turn is running', async () => {
    const lease1 = setup()
    lease1.runtime.start()
    lease1.state.lease = lease('command')
    lease1.wiring().onChordEvent?.(armed)
    await flush()
    expect(lease1.sent).toEqual([])
    const voice = setup()
    voice.runtime.start()
    voice.state.voiceBusy = true
    voice.wiring().onChordEvent?.(armed)
    await flush()
    expect(voice.sent).toEqual([])
  })
})

describe('dictation runtime: the recognized text (G22)', () => {
  it('only a dictation lease owns the transcript; a command lease or no lease leaves it to the caller', async () => {
    const h = setup()
    h.runtime.start()
    expect(h.runtime.onTranscript('synthetic words')).toBe(false)
    h.state.lease = lease('command')
    expect(h.runtime.onTranscript('synthetic words')).toBe(false)
    h.state.lease = lease('dictation')
    expect(h.runtime.onTranscript('synthetic words')).toBe(true)
    await flush()
    expect(h.ports.insertion.insert).not.toHaveBeenCalled() // no sealed turn: dropped, never forwarded
  })

  it('hands the text and the bound target to the insertion port when the dictation turn is sealed', async () => {
    const h = setup()
    h.runtime.start()
    h.wiring().onChordEvent?.(armed)
    await flush()
    h.state.lease = lease('dictation')
    h.runtime.report({ turnId: 'turn-a', phase: 'capturing' })
    h.wiring().onChordEvent?.({ type: 'released', reason: 'release' })
    expect(h.runtime.onTranscript('synthetic words')).toBe(true)
    await flush()
    expect(h.ports.insertion.insert).toHaveBeenCalledTimes(1)
    expect(h.ports.insertion.insert).toHaveBeenCalledWith(
      expect.objectContaining({ args: expect.objectContaining({ text: 'Synthetic words' }) })
    )
    expect(h.runtime.snapshot()).toMatchObject({ state: 'failed', reason: 'insertion_unsupported' })
  })

  it('the stored dictation language reaches the text pipeline and wins over detection (G25)', async () => {
    const dictate = async (language: string): Promise<string> => {
      const h = setup({ stored: { dictation: { ...DEFAULT_VOICE_ACTIONS_SETTINGS.dictation, language } } })
      h.runtime.start()
      h.wiring().onChordEvent?.(armed)
      await flush()
      h.state.lease = lease('dictation')
      h.runtime.report({ turnId: 'turn-a', phase: 'capturing' })
      h.wiring().onChordEvent?.({ type: 'released', reason: 'release' })
      h.runtime.onTranscript('we said i am here')
      await flush()
      return (h.ports.insertion.insert as ReturnType<typeof vi.fn>).mock.calls[0]![0].args.text
    }
    expect(await dictate('en')).toBe('We said I am here')
    expect(await dictate('fr')).toBe('We said i am here')
  })

  it('speech-finished is taken only for the matching dictation lease', async () => {
    const h = setup()
    h.runtime.start()
    h.wiring().onChordEvent?.(armed)
    await flush()
    h.state.lease = lease('dictation')
    h.runtime.onSpeechFinished('d'.repeat(48), { ok: false, reason: 'no_speech' })
    expect(h.runtime.active()).toBe(true)
    h.wiring().onChordEvent?.({ type: 'released', reason: 'release' })
    h.runtime.onSpeechFinished(SESSION, { ok: false, reason: 'no_speech' })
    expect(h.runtime.active()).toBe(false)
    expect(h.runtime.snapshot()).toMatchObject({ reason: 'no_speech' })
  })

  it('a renderer report is consumed only for the dictation turn id', async () => {
    const h = setup()
    h.runtime.start()
    h.wiring().onChordEvent?.(armed)
    await flush()
    expect(h.runtime.report({ turnId: 'someone-else', phase: 'failed', reason: 'microphone_unavailable' })).toBe(false)
    expect(h.runtime.active()).toBe(true)
    expect(h.runtime.report({ turnId: 'turn-a', phase: 'failed', reason: 'microphone_unavailable' })).toBe(true)
    expect(h.runtime.active()).toBe(false)
  })
})

describe('dictation runtime: the renderer status (G30)', () => {
  it('pushes the status on every snapshot change, with fixed copy and no turn id', async () => {
    const h = setup()
    h.runtime.start()
    const pushes = () =>
      h.statusSent.map((s) => s.payload as { revision: number; state: string; message: string | null })
    expect(pushes().at(-1)).toMatchObject({ state: 'idle', message: null, enabled: true })
    h.wiring().onChordEvent?.(armed)
    await flush()
    const all = pushes()
    expect(all.length).toBeGreaterThan(1)
    for (const p of all) {
      expect(DictationStatusSchema.safeParse(p).success).toBe(true)
      expect(JSON.stringify(p)).not.toContain('turn-a')
    }
    const revisions = all.map((p) => p.revision)
    expect(revisions).toEqual([...revisions].sort((a, b) => a - b))
    expect(h.runtime.status()).toEqual(all.at(-1))
  })

  it('pushes only fixed copy for a refusal reason', () => {
    const h = setup()
    h.runtime.start()
    h.state.meeting = true
    h.wiring().onChordEvent?.(armed)
    const last = h.statusSent.at(-1)?.payload as {
      message: string | null
    }
    expect(last.message === null || Object.values(DICTATION_REASON_COPY).includes(last.message)).toBe(true)
  })
})

describe('dictation runtime: a dead key is never silent', () => {
  it.each([
    ['running', 'running'],
    ['restarting', 'running'],
    ['paused', 'paused'],
    ['inert', 'unavailable'],
    ['failed', 'stopped'],
    ['stopped', 'stopped']
  ] as const)('watcher status %s reads as shortcut %s, pushed as soon as it changes', (status, shortcut) => {
    const h = setup()
    h.runtime.start()
    expect(h.runtime.status().shortcut).toBe('running')
    const before = h.statusSent.length
    chordState.status = status
    h.wiring().onStatus?.(status)
    expect(h.runtime.status().shortcut).toBe(shortcut)
    const last = h.statusSent.at(-1)?.payload as { shortcut: string; revision: number }
    expect(last.shortcut).toBe(shortcut)
    if (shortcut !== 'running') expect(h.statusSent.length).toBe(before + 1)
    expect(DictationStatusSchema.safeParse(last).success).toBe(true)
  })

  it('a watcher status change moves the revision forward, so the pill cannot drop it as stale', () => {
    const h = setup()
    h.runtime.start()
    const before = (h.statusSent.at(-1)?.payload as { revision: number }).revision
    chordState.status = 'paused'
    h.wiring().onStatus?.('paused')
    expect((h.statusSent.at(-1)?.payload as { revision: number }).revision).toBeGreaterThan(before)
  })

  it('switched off reads as off, whatever the watcher says', () => {
    const h = setup({ stored: { dictation: { ...DEFAULT_VOICE_ACTIONS_SETTINGS.dictation, enabled: false } } })
    h.runtime.start()
    chordState.status = 'paused'
    expect(h.runtime.status()).toMatchObject({ enabled: false, shortcut: 'off' })
  })
})

describe('dictation runtime: the insert mode reaches the macOS adapter', () => {
  it('reads the setting at every insertion: auto allows a paste fallback, type forbids it, a change applies at once', () => {
    let mode: 'auto' | 'type' = 'auto'
    const h = setup({
      ports: undefined,
      platform: 'darwin',
      getSettings: () => ({
        voiceActions: {
          ...DEFAULT_VOICE_ACTIONS_SETTINGS,
          dictation: { ...DEFAULT_VOICE_ACTIONS_SETTINGS.dictation, insertMode: mode }
        }
      })
    })
    h.runtime.start()
    const allow = macPortsDeps.calls.at(-1)?.allowPaste
    expect(allow?.()).toBe(true)
    mode = 'type'
    expect(allow?.()).toBe(false)
  })
})

describe('dictation runtime: the per-app paste list reaches both adapters', () => {
  it('reads the stored list at every insertion on macOS, empty by default, and a change applies at once', () => {
    let apps: string[] = []
    const h = setup({
      ports: undefined,
      platform: 'darwin',
      getSettings: () => ({
        voiceActions: {
          ...DEFAULT_VOICE_ACTIONS_SETTINGS,
          dictation: { ...DEFAULT_VOICE_ACTIONS_SETTINGS.dictation, pasteInApps: apps }
        }
      })
    })
    h.runtime.start()
    const read = macPortsDeps.calls.at(-1)?.pasteApps
    expect(read?.()).toEqual([])
    apps = [' Word ', 'word', 'Terminal']
    expect(read?.()).toEqual(['Word', 'Terminal'])
  })
})

describe('dictation runtime: a refusal with no visible window', () => {
  it('goes to notify (never silent) when the window is hidden, and stays in the pill when it is visible', async () => {
    const notify = vi.fn()
    let visible = false
    const h = setup({
      notify,
      window: () => ({
        isDestroyed: () => false,
        isVisible: () => visible,
        webContents: { send: () => undefined }
      })
    })
    h.runtime.start()
    h.wiring().onChordEvent?.(armed)
    await flush()
    expect(notify).toHaveBeenCalledWith(DICTATION_REASON_COPY.window_hidden)

    notify.mockClear()
    visible = true
    h.wiring().onChordEvent?.({ type: 'released', reason: 'release' })
    h.wiring().onChordEvent?.(armed)
    await flush()
    expect(notify).not.toHaveBeenCalled()
  })
})

describe('dictation runtime: lifecycle (G22)', () => {
  it('a hard stop, a meeting and a renderer reset end the turn; refresh re-reads the setting', async () => {
    for (const end of ['hard', 'meeting', 'reset'] as const) {
      const h = setup()
      h.runtime.start()
      h.wiring().onChordEvent?.(armed)
      await flush()
      if (end === 'hard') h.runtime.onHardStop('sign-out')
      else if (end === 'meeting') h.runtime.onMeetingReserved()
      else h.runtime.onRendererReset()
      expect(h.runtime.active(), end).toBe(false)
    }
  })

  it('a sign-out reaches the watcher; sign-in lets it start again', () => {
    const h = setup()
    h.runtime.onHardStop('sign-out')
    expect(chordFake.onInputSessionStop).toHaveBeenCalledWith('sign-out')
    h.runtime.onSignedIn()
    expect(chordFake.onSignedIn).toHaveBeenCalledOnce()
  })

  it('dispose stops the watcher and ends the turn; a second dispose is safe', async () => {
    const h = setup()
    h.runtime.start()
    h.wiring().onChordEvent?.(armed)
    await flush()
    h.runtime.dispose()
    h.runtime.dispose()
    expect(chordFake.stop).toHaveBeenCalled()
    expect(h.runtime.active()).toBe(false)
  })
})

describe('dictation runtime: the encrypted segment journal (G26)', () => {
  const sinkFake = () => ({
    segmentRecognized: vi.fn(),
    draftPreserved: vi.fn(),
    inserted: vi.fn(),
    turnEnded: vi.fn()
  })

  async function dictate(h: ReturnType<typeof setup>): Promise<void> {
    h.runtime.start()
    h.wiring().onChordEvent?.(armed)
    await flush()
    h.state.lease = lease('dictation')
    h.runtime.report({ turnId: 'turn-a', phase: 'capturing' })
    h.wiring().onChordEvent?.({ type: 'released', reason: 'release' })
    h.runtime.onTranscript('synthetic words')
    await flush()
  }

  it('resolves the memory on every use, so a memory installed after the runtime was built still journals', async () => {
    const sink = sinkFake()
    const current: { value: { sink: ReturnType<typeof sinkFake> } | null } = { value: null }
    const h = setup({ memory: () => current.value as never })
    current.value = { sink }
    await dictate(h)
    expect(sink.segmentRecognized).toHaveBeenCalledWith('turn-a', 'Synthetic words', 'synthetic words')
    expect(sink.draftPreserved).not.toHaveBeenCalled()
    expect(sink.turnEnded).toHaveBeenCalledWith('turn-a')
  })

  it('a runtime with no memory installed dictates exactly as before', async () => {
    const h = setup({ memory: () => null })
    await dictate(h)
    expect(h.ports.insertion.insert).toHaveBeenCalledTimes(1)
  })

  it('a kept draft reaches the journal through the guard sink when the runtime is disposed', async () => {
    const sink = sinkFake()
    const h = setup({ memory: () => ({ sink }) as never })
    await dictate(h)
    h.runtime.dispose()
    expect(sink.draftPreserved).toHaveBeenCalledWith('turn-a', expect.objectContaining({ text: 'Synthetic words' }))
  })
})

describe('dictation runtime: the recognizer is released after the burst', () => {
  async function dictate(h: ReturnType<typeof setup>): Promise<void> {
    h.runtime.start()
    h.wiring().onChordEvent?.(armed)
    await flush()
    h.state.lease = lease('dictation')
    h.runtime.report({ turnId: 'turn-a', phase: 'capturing' })
    h.wiring().onChordEvent?.({ type: 'released', reason: 'release' })
    h.runtime.onTranscript('synthetic words')
    await flush()
  }

  it('releases the model 60s after a turn, not before, not at boot, and not while speech is shared', async () => {
    const release = vi.fn(async () => {})
    const ensure = vi.fn(async () => {})
    const idle = setup({
      parakeet: { ensure, release },
      asrSharedBusy: () => false
    } as Partial<DictationRuntimeDeps>)
    idle.runtime.start()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(release).not.toHaveBeenCalled()

    await dictate(idle)
    await vi.advanceTimersByTimeAsync(59_999)
    expect(release).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(release).toHaveBeenCalledTimes(1)

    const busyRelease = vi.fn(async () => {})
    const busy = setup({
      parakeet: { ensure: vi.fn(async () => {}), release: busyRelease },
      asrSharedBusy: () => true
    } as Partial<DictationRuntimeDeps>)
    await dictate(busy)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(busyRelease).not.toHaveBeenCalled()
  })

  it('releases once a shared owner lets go, without releasing while that owner holds it', async () => {
    let shared = true
    const release = vi.fn(async () => {})
    const h = setup({
      parakeet: { ensure: vi.fn(async () => {}), release },
      asrSharedBusy: () => shared
    } as Partial<DictationRuntimeDeps>)
    await dictate(h)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(release).not.toHaveBeenCalled()
    shared = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('does not load a new turn until the in-flight release has finished', async () => {
    let open: (() => void) | null = null
    const order: string[] = []
    const ensure = vi.fn(async () => {
      order.push('ensure')
    })
    const release = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          open = () => {
            order.push('release')
            resolve()
          }
        })
    )
    const h = setup({
      parakeet: { ensure, release },
      asrSharedBusy: () => false
    } as Partial<DictationRuntimeDeps>)
    await dictate(h)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(release).toHaveBeenCalledTimes(1)
    h.state.lease = null
    h.wiring().onChordEvent?.(armed)
    await flush()
    expect(order.filter((item) => item === 'ensure').length).toBe(1)
    open!()
    await flush()
    expect(order.filter((item) => item === 'ensure').length).toBe(2)
    expect(order.at(-2)).toBe('release')
    expect(order.at(-1)).toBe('ensure')
  })

  it('does not load again if dispose wins the in-flight release', async () => {
    let open: (() => void) | null = null
    const ensure = vi.fn(async () => {})
    const release = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          open = resolve
        })
    )
    const h = setup({
      parakeet: { ensure, release },
      asrSharedBusy: () => false
    } as Partial<DictationRuntimeDeps>)
    await dictate(h)
    await vi.advanceTimersByTimeAsync(60_000)
    h.state.lease = null
    h.wiring().onChordEvent?.(armed)
    await flush()
    const armedCalls = ensure.mock.calls.length
    h.runtime.dispose()
    open!()
    await flush()
    expect(ensure.mock.calls.length).toBe(armedCalls)
  })
})

describe('dictation runtime: nothing of a finished dictation stays on this computer', () => {
  it('keeps no recording and no text once the words are delivered, with remembering off', async () => {
    vi.useRealTimers()
    const userData = mkdtempSync(join(tmpdir(), 'metis-dictation-disk-'))
    installDictationAssist(
      bootstrapDictationAssist({
        ipcMain: { handle: vi.fn() },
        authorizeSender: vi.fn(),
        requireAuth: () => true,
        userDataPath: () => userData,
        readSettings: () => null
      })
    )
    let sink: DictationCaptureSink | undefined
    const begin = vi.fn()
    const capture: DictationCaptureHost = {
      attach: (s) => void (sink = s),
      begin,
      end: () => undefined,
      busy: () => false,
      canShow: () => true,
      show: () => undefined,
      configure: () => undefined,
      dispose: () => undefined
    }
    const insert: DictationHostPorts['insertion']['insert'] = async (req) => ({
      outcome: 'verified',
      evidenceId: 'ev-1',
      receipt: {
        operationId: req.args.operationId,
        targetFingerprint: req.args.targetFingerprint,
        textHash: req.args.textHash,
        argsHash: req.argsHash
      }
    })
    const h = setup({
      capture,
      ports: {
        target: { captureTarget: async () => ({ kind: 'target', target: target() }) },
        insertion: { insert }
      }
    })
    try {
      h.runtime.start()
      h.wiring().onChordEvent?.(armed)
      await vi.waitFor(() => expect(begin).toHaveBeenCalled())
      sink!.capturing('turn-a')
      sink!.onAudioFrame?.(new Float32Array(1600).fill(0.2))
      h.wiring().onChordEvent?.({ type: 'released', reason: 'release' })
      sink!.transcript('turn-a', 'send the quarterly figures on friday')
      await vi.waitFor(() => expect(h.runtime.snapshot().state).toBe('done'))
      const counts = join('dictation-insights', 'voice-insights.json')
      await vi.waitFor(() => expect(existsSync(join(userData, counts))).toBe(true))
      await new Promise((resolve) => setTimeout(resolve, 300))

      const files = readdirSync(userData, { recursive: true, encoding: 'utf8' }).filter((name) =>
        statSync(join(userData, name)).isFile()
      )
      expect(files).toEqual([counts])
      expect(readFileSync(join(userData, counts), 'utf8')).not.toContain('quarterly')
    } finally {
      h.runtime.dispose()
      installDictationAssist(null)
      rmSync(userData, { recursive: true, force: true })
    }
  })
})
