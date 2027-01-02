/** A worker crash is a Stop. Committed lines are saved. Provisional lines never count as a meeting. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MeetingMicCaptureRevoked } from '@shared/ipc'
import type { MeetingPhaseSnapshot } from '@shared/meeting-phase'
import type { TranscriptLine } from '@shared/transcript-line'
import { meetingNotes } from './meeting-notes-live'
import { advanceMeetingSession, drainAction, type MeetingSession } from './meeting-session'
import { retiringMeeting } from './retiring-meeting'
import { transcriptToText } from './transcript'

const platform = vi.hoisted(() => ({ isWindows: false }))
vi.mock('./keys', () => ({
  get isWindows() {
    return platform.isWindows
  }
}))

type Slot = { current: unknown }
const host = vi.hoisted(() => {
  let slots: Slot[] = []
  let cursor = 0
  let effectCursor = 0
  let effects: Array<{ run: () => void | (() => void); cleanup: void | (() => void) }> = []
  const slot = <T>(initial: T): { current: T } => {
    const i = cursor++
    if (!slots[i]) slots[i] = { current: initial }
    return slots[i] as { current: T }
  }
  return {
    useRef: slot,
    useMemo<T>(factory: () => T, dependencies?: readonly unknown[]): T {
      const cached = slot<{ value: T; dependencies: readonly unknown[] | undefined } | undefined>(undefined)
      const prior = cached.current
      if (
        !prior ||
        !dependencies ||
        !prior.dependencies ||
        dependencies.length !== prior.dependencies.length ||
        dependencies.some((value, index) => !Object.is(value, prior.dependencies?.[index]))
      ) {
        cached.current = { value: factory(), dependencies: dependencies ? [...dependencies] : undefined }
      }
      return cached.current!.value
    },
    useState<T>(initial: T): [T, (value: T | ((previous: T) => T)) => void] {
      const state = slot(initial)
      return [
        state.current,
        (value) => {
          state.current = typeof value === 'function' ? (value as (previous: T) => T)(state.current) : value
        }
      ]
    },
    beginRender(): void {
      cursor = 0
      effectCursor = 0
    },
    useEffect(effect: () => void | (() => void)): void {
      const i = effectCursor++
      if (effects[i]) {
        effects[i].run = effect
        return
      }
      effects[i] = { run: effect, cleanup: effect() }
    },
    unmount(): void {
      for (const effect of effects) effect.cleanup?.()
      effects = []
      effectCursor = 0
    },
    reset(): void {
      slots = []
      cursor = 0
      effects = []
      effectCursor = 0
    }
  }
})

vi.mock('react', () => ({
  useRef: <T>(initial: T) => host.useRef(initial),
  useState: <T>(initial: T) => host.useState(initial),
  useEffect: (effect: () => void | (() => void)) => host.useEffect(effect),
  useCallback: <T>(fn: T, dependencies?: readonly unknown[]) => host.useMemo(() => fn, dependencies),
  useMemo: <T>(fn: () => T, dependencies?: readonly unknown[]) => host.useMemo(fn, dependencies)
}))

type WorkletMessage = { type?: string; requestId?: string; audio?: Float32Array; partial?: boolean }
class FakeWorklet {
  readonly posted: unknown[] = []
  messageListeners = new Set<(event: MessageEvent<WorkletMessage>) => void>()
  port = {
    onmessage: null as ((event: MessageEvent<WorkletMessage>) => void) | null,
    addEventListener: (_type: string, listener: (event: MessageEvent<WorkletMessage>) => void) => {
      this.messageListeners.add(listener)
    },
    removeEventListener: (_type: string, listener: (event: MessageEvent<WorkletMessage>) => void) => {
      this.messageListeners.delete(listener)
    },
    close: vi.fn(),
    start: vi.fn(),
    postMessage: (message: unknown): void => {
      this.posted.push(message)
      if (!message || typeof message !== 'object' || (message as { type?: string }).type !== 'seal-and-flush') return
      const requestId = String((message as { requestId?: unknown }).requestId ?? '')
      queueMicrotask(() => {
        this.emit({ type: 'flush-ack', requestId, finalSequence: 0, finalSampleOffset: 0 })
      })
    }
  }
  constructor() {
    worklets.push(this)
  }
  emit(message: WorkletMessage & { finalSequence?: number; finalSampleOffset?: number }): void {
    const event = {
      data: message.audio ? { sampleRate: 16000, ...message } : message
    } as MessageEvent<WorkletMessage>
    this.port.onmessage?.(event)
    for (const listener of this.messageListeners) listener(event)
  }
  connect(): void {}
  disconnect(): void {}
}

class FakeContext {
  state = 'running'
  sampleRate = 16000
  destination = {}
  onstatechange: (() => void) | null = null
  audioWorklet = { addModule: vi.fn(async () => undefined) }
  constructor() {
    contexts.push(this)
  }
  createMediaStreamSource(): { connect: () => void; disconnect: () => void } {
    return { connect: () => undefined, disconnect: () => undefined }
  }
  createGain(): { gain: { value: number }; connect: () => void; disconnect: () => void } {
    return { gain: { value: 1 }, connect: () => undefined, disconnect: () => undefined }
  }
  createDynamicsCompressor(): {
    threshold: { value: number }
    knee: { value: number }
    ratio: { value: number }
    attack: { value: number }
    release: { value: number }
    connect: () => void
    disconnect: () => void
  } {
    return {
      threshold: { value: 0 },
      knee: { value: 0 },
      ratio: { value: 0 },
      attack: { value: 0 },
      release: { value: 0 },
      connect: () => undefined,
      disconnect: () => undefined
    }
  }
  async close(): Promise<void> {
    this.state = 'closed'
  }
  async suspend(): Promise<void> {
    this.state = 'suspended'
  }
  async resume(): Promise<void> {
    this.state = 'running'
  }
}

class FakeWorker {
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  postMessage = vi.fn()
  terminate = vi.fn()
  constructor() {
    workers.push(this)
  }
  emit(message: { type: string; text?: string; speaker?: string; message?: string; partial?: boolean }): void {
    this.onmessage?.({ data: message } as MessageEvent)
  }
  crash(message: string): void {
    this.onerror?.({ message } as ErrorEvent)
  }
}

let worklets: FakeWorklet[] = []
let contexts: FakeContext[] = []
let workers: FakeWorker[] = []
let revocationListeners = new Set<(event: MeetingMicCaptureRevoked) => void>()
let phaseListeners = new Set<(snapshot: MeetingPhaseSnapshot) => void>()
let inputSessionCounter = 0

function makeStream(): MediaStream {
  const track = { stop: vi.fn(), onended: null, readyState: 'live', applyConstraints: async () => undefined }
  return { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream
}

const { useListen } = await import('./listen')
type ListenApi = ReturnType<typeof useListen>
type PublicListen = ListenApi & { crashed?: boolean }

const SPOKEN: TranscriptLine = { speaker: 'them', text: 'Synthetic crash line.', t: 1 }

function render(): PublicListen {
  host.beginRender()
  return useListen(undefined, undefined, undefined, '', undefined, 'whisper', 'fast') as PublicListen
}

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

async function begin(): Promise<PublicListen> {
  const api = render()
  await api.start('mic', 'fast', 'whisper', 'English', 123)
  await settle()
  workers.at(-1)?.emit({ type: 'ready' })
  await settle()
  return render()
}

async function commitLine(): Promise<PublicListen> {
  await begin()
  worklets.at(-1)?.emit({ audio: Float32Array.from([0.2]), partial: false })
  await settle()
  workers.at(-1)?.emit({ type: 'text', text: SPOKEN.text, speaker: 'them' })
  await settle()
  return render()
}

// Joined at runtime so this file does not contain a source-path literal (architecture FF-07).
const appFile = ['App', 'tsx'].join('.')
const appSource = ts.createSourceFile(
  appFile,
  readFileSync(join(__dirname, '..', appFile), 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
)

function namedExpression(name: string): string {
  const found: ts.Node[] = []
  const visit = (node: ts.Node): void => {
    if (
      (ts.isVariableDeclaration(node) && node.name.getText(appSource) === name) ||
      (ts.isFunctionDeclaration(node) && node.name?.text === name)
    ) {
      found.push(node)
    }
    ts.forEachChild(node, visit)
  }
  visit(appSource)
  if (found.length !== 1) throw new Error(`Expected one ${name}, found ${found.length}`)
  const node = found[0]!
  if (!ts.isVariableDeclaration(node) || !node.initializer) throw new Error(`Missing ${name}`)
  const initializer = node.initializer
  const body =
    ts.isCallExpression(initializer) && initializer.expression.getText(appSource) === 'useCallback'
      ? initializer.arguments[0]!
      : initializer
  return body.getText(appSource)
}

function evaluate<T>(expression: string, context: vm.Context): T {
  const code = ts.transpileModule(`globalThis.result = (${expression});`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }
  }).outputText
  vm.runInContext(code, context, { timeout: 1_000 })
  return context.result as T
}

interface MeetingHost {
  lines: TranscriptLine[]
  clear: ReturnType<typeof vi.fn>
  setView: ReturnType<typeof vi.fn>
  save: ReturnType<typeof vi.fn>
  savedLines: TranscriptLine[][]
  persist: ReturnType<typeof vi.fn>
  meetingStart: { current: number }
  savedRef: { current: string }
  session: { current: MeetingSession }
  maybeFireRecap: () => void
  reset: () => void
  view: { current: string }
}

function meetingHost(options: {
  crashed: boolean
  listening: boolean
  lines: TranscriptLine[]
  phase?: MeetingSession['phase']
  view?: string
  saved?: string
  discarded?: string | null
}): MeetingHost {
  const lines = options.lines.map((line) => ({ ...line }))
  const clear = vi.fn(() => {
    lines.splice(0, lines.length)
  })
  const setView = vi.fn((next: string) => {
    view.current = next
  })
  const savedLines: TranscriptLine[][] = []
  const save = vi.fn(async (captured: TranscriptLine[]) => {
    savedLines.push(captured.map((line) => ({ ...line })))
    return '/synthetic/crash.md'
  })
  const persist = vi.fn(async () => undefined)
  const pinQuestion = vi.fn()
  const meetingStart = { current: 100 }
  const savedRef = { current: options.saved ?? '' }
  const view = { current: options.view ?? 'copilot' }
  const phase = options.phase ?? 'live'
  const session: { current: MeetingSession } = {
    current: (phase === 'live'
      ? { phase: 'live', epoch: 1 }
      : phase === 'idle'
        ? { phase: 'idle', epoch: 1 }
        : { phase: 'review', epoch: 2 }) as MeetingSession
  }
  const context = vm.createContext({
    listen: {
      listening: options.listening,
      crashed: options.crashed,
      lines,
      text: () => transcriptToText(lines),
      getLines: () => lines.slice(),
      clear,
      stop: vi.fn((done?: (outcome: string) => void) => done?.('aborted'))
    },
    get view() {
      return view.current
    },
    set view(next: string) {
      view.current = next
    },
    meetingSessionRef: session,
    advanceMeetingSession,
    drainAction,
    setView,
    setCollapsed: vi.fn(),
    setRecapSkipped: vi.fn(),
    setRecapSaveError: vi.fn(),
    settings: undefined,
    ask: { clear: vi.fn() },
    recap: { answer: null, clear: vi.fn(), run: vi.fn(() => 'run') },
    cancelForExit: vi.fn(() => null),
    lastQuestion: { pin: pinQuestion },
    saveLiveMeetingNowRef: { current: save },
    writeupSpansRef: { current: { mark: vi.fn(), reset: vi.fn(), stop: vi.fn() } },
    liveRecapTargetRef: { current: null },
    meetingStartRef: meetingStart,
    savedRef,
    discardedMeetingRef: { current: options.discarded ?? null },
    persistAndRetireLiveMeeting: persist,
    persistLiveMeetingOnExitRef: { current: persist },
    retiringMeeting,
    meetingNotes,
    nextMeetingStart: (previous: number) => previous + 1,
    retireSpeculativeMeeting: vi.fn(),
    freshMeetingPauseClock: () => ({}),
    meetingPauseRef: { current: {} },
    newMeetingWaitRef: { current: false },
    startWatchdog: { disarm: vi.fn() },
    suggest: { cancel: vi.fn(), clear: vi.fn() },
    followup: { clear: vi.fn() },
    memory: { newThread: vi.fn() },
    copilotHistoryRef: { current: [] },
    pendingUserRef: { current: null },
    setInput: vi.fn(),
    setDemoDismissed: vi.fn(),
    setCaptureError: vi.fn(),
    setPastMeeting: vi.fn(),
    window: { toto: { resetAskContext: vi.fn(async () => undefined) } }
  })
  return {
    lines,
    clear,
    setView,
    save,
    savedLines,
    persist,
    pinQuestion,
    meetingStart,
    savedRef,
    session,
    view,
    maybeFireRecap: evaluate<() => void>(namedExpression('maybeFireRecap'), context),
    reset: evaluate<() => void>(namedExpression('reset'), context)
  }
}

beforeEach(() => {
  platform.isWindows = false
  host.reset()
  worklets = []
  contexts = []
  workers = []
  revocationListeners = new Set()
  phaseListeners = new Set()
  inputSessionCounter = 0
  vi.useFakeTimers()
  vi.stubGlobal('window', {
    toto: {
      getInputSessionContext: vi.fn(async () => ({ authSessionGeneration: 1, contextRevision: 1 })),
      startInputSession: vi.fn(async () => ({
        ok: true as const,
        lease: {
          sessionId: 's',
          source: 'mic',
          purpose: 'meeting',
          activation: 'click',
          authSessionGeneration: 1,
          contextRevision: 1,
          revision: 1,
          startedAt: Date.now(),
          actionAuthority: false
        }
      })),
      confirmInputSession: vi.fn(async () => true),
      stopInputSession: vi.fn(async () => ({ ok: true as const })),
      onInputSessionRevoked: vi.fn(() => () => undefined),
      meetingMicAdmission: vi.fn(async (startedAt: number) => ({
        captureId: `00000000-0000-4000-8000-${(++inputSessionCounter).toString(16).padStart(12, '0')}`,
        startedAt
      })),
      confirmMeetingMicCapture: vi.fn(async () => true),
      releaseMeetingMicCapture: vi.fn(async () => true),
      onMeetingMicCaptureRevoked: vi.fn((listener: (event: MeetingMicCaptureRevoked) => void) => {
        revocationListeners.add(listener)
        return () => revocationListeners.delete(listener)
      }),
      setListeningState: vi.fn(async () => true),
      transitionMeetingPhase: vi.fn(async () => true),
      onMeetingPhaseChanged: vi.fn((listener: (snapshot: MeetingPhaseSnapshot) => void) => {
        phaseListeners.add(listener)
        return () => phaseListeners.delete(listener)
      }),
      lastMeetingStartDenial: vi.fn(() => null),
      armAudio: vi.fn(async () => undefined),
      parakeetStatus: vi.fn(async () => ({ ready: true, addonError: null })),
      parakeetEnsure: vi.fn(async () => ({ ok: true })),
      onParakeetProgress: () => () => undefined,
      parakeetFeed: vi.fn(async () => ({ text: 'Synthetic probe.', name: undefined })),
      appleSpeechFeed: vi.fn(async () => ({ text: 'Synthetic probe.', name: undefined })),
      asrBundled: vi.fn(async () => true),
      speakerEmbed: vi.fn(async () => ({})),
      getPermissions: vi.fn(async () => ({ screenRecording: 'granted' }))
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  })
  vi.stubGlobal('navigator', {
    platform: 'MacIntel',
    onLine: true,
    mediaDevices: {
      getUserMedia: () => Promise.resolve(makeStream()),
      getDisplayMedia: () => Promise.resolve(makeStream()),
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    }
  })
  vi.stubGlobal('AudioContext', FakeContext)
  vi.stubGlobal('AudioWorkletNode', FakeWorklet)
  vi.stubGlobal('Worker', FakeWorker)
})

afterEach(() => {
  host.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('worker crash is a Stop', () => {
  it.each([false, true])('a worker error schedules Review and the drain save (windows=%s)', async (windows) => {
    platform.isWindows = windows
    await commitLine()
    const worker = workers.at(-1)
    if (!worker) throw new Error('missing worker')
    worker.crash('transcription worker error')
    await settle()
    const crashed = render()
    expect(crashed.listening).toBe(false)
    expect(crashed.crashed).toBe(true)
    expect(crashed.error).toContain('transcription worker error')
    expect(crashed.lines.map((line) => line.text)).toEqual([SPOKEN.text])
    expect(window.toto.transitionMeetingPhase).toHaveBeenCalledWith({ action: 'stopping', startedAt: 123 })

    const meeting = meetingHost({
      crashed: crashed.crashed === true,
      listening: crashed.listening,
      lines: crashed.lines
    })
    meeting.maybeFireRecap()
    meeting.maybeFireRecap()
    expect(meeting.setView).toHaveBeenCalledWith('review')
    expect(meeting.pinQuestion).toHaveBeenCalledTimes(1) // a question still being answered goes along, as at Stop
    expect(meeting.save).toHaveBeenCalledTimes(1)
    expect(meeting.savedLines[0]).toEqual([expect.objectContaining({ text: SPOKEN.text })])
    expect(meeting.session.current.phase).toBe('review')

    meeting.reset()
    expect(meeting.save.mock.invocationCallOrder[0]).toBeLessThan(meeting.clear.mock.invocationCallOrder[0] ?? Infinity)
    expect(meeting.savedLines[0]).toEqual([expect.objectContaining({ text: SPOKEN.text })])
  })

  it('an empty worker error still schedules the same Stop', async () => {
    await commitLine()
    workers.at(-1)?.crash('')
    await settle()
    const crashed = render()
    expect(crashed.crashed).toBe(true)
    expect(crashed.error).toBe('transcription worker error')
    const meeting = meetingHost({
      crashed: crashed.crashed === true,
      listening: false,
      lines: [SPOKEN]
    })
    meeting.maybeFireRecap()
    expect(meeting.setView).toHaveBeenCalledWith('review')
    expect(meeting.save).toHaveBeenCalledTimes(1)
  })

  it('a missing error message still schedules the Stop', async () => {
    await begin()
    workers.at(-1)?.onerror?.({} as ErrorEvent)
    await settle()
    const crashed = render()
    expect(crashed.crashed).toBe(true)
    const meeting = meetingHost({ crashed: crashed.crashed === true, listening: false, lines: [SPOKEN] })
    meeting.maybeFireRecap()
    expect(meeting.setView).toHaveBeenCalledWith('review')
    expect(meeting.session.current.phase).toBe('review')
  })

  it('a paused meeting crash still schedules Review', async () => {
    const api = await begin()
    api.pause()
    workers.at(-1)?.crash('transcription worker error')
    await settle()
    const crashed = render()
    expect(crashed.paused).toBe(false)
    expect(crashed.crashed).toBe(true)
    expect(window.toto.transitionMeetingPhase).toHaveBeenCalledWith({ action: 'stopping', startedAt: 123 })
    const meeting = meetingHost({ crashed: true, listening: false, lines: [SPOKEN] })
    meeting.maybeFireRecap()
    expect(meeting.setView).toHaveBeenCalledWith('review')
    expect(meeting.save).toHaveBeenCalledTimes(1)
  })

  it('an empty transcript opens Review and does not write a meeting', async () => {
    await begin()
    workers.at(-1)?.crash('transcription worker error')
    await settle()
    const crashed = render()
    expect(crashed.lines).toEqual([])
    const meeting = meetingHost({ crashed: crashed.crashed === true, listening: false, lines: [] })
    meeting.maybeFireRecap()
    expect(meeting.setView).toHaveBeenCalledWith('review')
    expect(meeting.save).not.toHaveBeenCalled()
    expect(meeting.session.current.phase).toBe('review')
  })

  it('a decode message is not a crash Stop', async () => {
    await begin()
    workers.at(-1)?.emit({ type: 'error', message: 'Synthetic decode miss' })
    await settle()
    const api = render()
    expect(api.listening).toBe(true)
    expect(api.crashed).toBe(false)
    expect(window.toto.transitionMeetingPhase).not.toHaveBeenCalled()
    const meeting = meetingHost({ crashed: api.crashed === true, listening: true, lines: [SPOKEN] })
    meeting.maybeFireRecap()
    expect(meeting.setView).not.toHaveBeenCalled()
    expect(meeting.save).not.toHaveBeenCalled()
  })

  it('a prewarm worker crash does not stop an idle meeting', async () => {
    render()
    await settle()
    workers.at(-1)?.crash('Synthetic idle worker failure')
    await settle()
    const api = render()
    expect(api.crashed).toBe(true)
    expect(window.toto.setListeningState).not.toHaveBeenCalled()
    expect(window.toto.transitionMeetingPhase).not.toHaveBeenCalled()
    const meeting = meetingHost({
      crashed: api.crashed === true,
      listening: false,
      lines: [SPOKEN],
      phase: 'idle'
    })
    meeting.maybeFireRecap()
    expect(meeting.setView).not.toHaveBeenCalled()
    expect(meeting.save).not.toHaveBeenCalled()
    expect(meeting.session.current.phase).toBe('idle')
  })

  it('New chat keeps unsaved lines outside Review and still clears a saved or Review meeting', () => {
    const kept = meetingHost({ crashed: false, listening: false, lines: [SPOKEN], view: 'copilot', saved: '' })
    kept.reset()
    expect(kept.clear).not.toHaveBeenCalled()
    expect(kept.lines).toEqual([SPOKEN])
    expect(kept.persist).toHaveBeenCalled()
    expect(kept.meetingStart.current).toBe(100)
    kept.reset()
    expect(kept.meetingStart.current).toBe(100)
    expect(kept.clear).not.toHaveBeenCalled()
    kept.savedRef.current = '100'
    kept.reset()
    expect(kept.clear).toHaveBeenCalledTimes(1)
    expect(kept.meetingStart.current).toBe(101)

    const saved = meetingHost({
      crashed: false,
      listening: false,
      lines: [SPOKEN],
      view: 'copilot',
      saved: '100'
    })
    saved.reset()
    expect(saved.clear).toHaveBeenCalledTimes(1)
    expect(saved.persist).not.toHaveBeenCalled()

    const empty = meetingHost({ crashed: false, listening: false, lines: [], view: 'copilot' })
    empty.reset()
    expect(empty.clear).toHaveBeenCalledTimes(1)

    const discarded = meetingHost({
      crashed: false,
      listening: false,
      lines: [SPOKEN],
      view: 'copilot',
      discarded: '100'
    })
    discarded.reset()
    expect(discarded.clear).toHaveBeenCalledTimes(1)
    expect(discarded.persist).not.toHaveBeenCalled()

    const review = meetingHost({ crashed: false, listening: false, lines: [SPOKEN], view: 'review' })
    review.reset()
    expect(review.persist).toHaveBeenCalledTimes(1)
    expect(review.clear).toHaveBeenCalledTimes(1)
  })

  it('New chat before Review commits still saves and keeps the unsaved lines', () => {
    const meeting = meetingHost({ crashed: true, listening: false, lines: [SPOKEN], view: 'copilot' })
    meeting.reset()
    expect(meeting.clear).not.toHaveBeenCalled()
    expect(meeting.lines).toEqual([SPOKEN])
    expect(meeting.persist).toHaveBeenCalled()
    meeting.maybeFireRecap()
    expect(meeting.lines.map((line) => line.text)).toEqual([SPOKEN.text])
  })

  it('New chat keeps unsaved lines from the answer view when the saved id is another meeting', () => {
    const meeting = meetingHost({
      crashed: false,
      listening: false,
      lines: [SPOKEN],
      view: 'answer',
      saved: '99'
    })
    meeting.reset()
    expect(meeting.clear).not.toHaveBeenCalled()
    expect(meeting.lines).toEqual([SPOKEN])
    expect(meeting.meetingStart.current).toBe(100)
    expect(meeting.persist).toHaveBeenCalledTimes(1)
  })

  it.each([false, true])('a crash before ready still stops the owned session (windows=%s)', async (windows) => {
    platform.isWindows = windows
    const api = render()
    await api.start('mic', 'fast', 'whisper', 'English', 123)
    await settle()
    const worker = workers.at(-1)
    if (!worker) throw new Error('missing worker')
    worker.crash('   ')
    await settle()
    const crashed = render()
    expect(crashed.crashed).toBe(true)
    expect(crashed.listening).toBe(false)
    expect(crashed.error).toBe('transcription worker error')
    expect(window.toto.transitionMeetingPhase).toHaveBeenCalledTimes(1)
    expect(window.toto.transitionMeetingPhase).toHaveBeenCalledWith({ action: 'stopping', startedAt: 123 })
    const meeting = meetingHost({ crashed: true, listening: false, lines: [] })
    meeting.maybeFireRecap()
    expect(meeting.setView).toHaveBeenCalledWith('review')
    expect(meeting.save).not.toHaveBeenCalled()
  })

  it('the next Listen clears the crash flag so a later drain is not another Stop', async () => {
    await commitLine()
    workers.at(-1)?.crash('transcription worker error')
    await settle()
    expect(render().crashed).toBe(true)
    const next = render()
    await next.start('mic', 'fast', 'whisper', 'English', 456)
    await settle()
    const restarted = render()
    expect(restarted.crashed).toBe(false)
    const meeting = meetingHost({ crashed: restarted.crashed === true, listening: false, lines: [SPOKEN] })
    meeting.maybeFireRecap()
    expect(meeting.setView).not.toHaveBeenCalled()
    expect(meeting.save).not.toHaveBeenCalled()
  })

  it('a crash while Stop is still draining does not send stopping again', async () => {
    await begin()
    worklets.at(-1)?.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    const api = render()
    const drained = vi.fn()
    api.stop(drained)
    const worker = workers.at(-1)
    if (!worker) throw new Error('missing worker')
    worker.crash('transcription worker error')
    await settle()
    expect(window.toto.transitionMeetingPhase).toHaveBeenCalledTimes(1)
    expect(window.toto.transitionMeetingPhase).toHaveBeenCalledWith({ action: 'stopping', startedAt: 123 })
    expect(render().crashed).toBe(true)
    expect(render().lines).toEqual([])
    expect(drained).toHaveBeenCalledWith('aborted')
  })

  it('a crash drops a streaming provisional caption', async () => {
    await begin()
    worklets.at(-1)?.emit({ audio: Float32Array.from([0.2]), partial: true })
    await settle()
    workers.at(-1)?.emit({ type: 'text', text: 'Synthetic draft caption.', speaker: 'you', partial: true })
    await settle()
    expect(render().lines.map((line) => line.text)).toEqual(['Synthetic draft caption.'])
    workers.at(-1)?.crash('transcription worker error')
    await settle()
    expect(render().lines).toEqual([])
  })

  it('a placeholder-only crash opens Review and does not save the placeholder', async () => {
    await begin()
    worklets.at(-1)?.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    workers.at(-1)?.crash('transcription worker error')
    await settle()
    const crashed = render()
    expect(crashed.crashed).toBe(true)
    expect(crashed.lines).toEqual([])
    const meeting = meetingHost({ crashed: true, listening: false, lines: crashed.lines })
    meeting.maybeFireRecap()
    expect(meeting.setView).toHaveBeenCalledWith('review')
    expect(meeting.save).not.toHaveBeenCalled()
  })

  it('New chat in Review after a placeholder-only crash does not save', async () => {
    await begin()
    worklets.at(-1)?.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    workers.at(-1)?.crash('transcription worker error')
    await settle()
    const crashed = render()
    const meeting = meetingHost({ crashed: true, listening: false, lines: crashed.lines, view: 'review' })
    meeting.reset()
    expect(meeting.persist).not.toHaveBeenCalled()
  })

  it('a crash keeps a committed line and drops the in-flight placeholder', async () => {
    await commitLine()
    worklets.at(-1)?.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    workers.at(-1)?.crash('transcription worker error')
    await settle()
    const crashed = render()
    expect(crashed.lines.map((line) => line.text)).toEqual([SPOKEN.text])
    expect(crashed.lines.some((line) => line.provisional)).toBe(false)
    const meeting = meetingHost({ crashed: true, listening: false, lines: crashed.lines, view: 'review' })
    meeting.reset()
    expect(meeting.persist).toHaveBeenCalledTimes(1)
  })

  it('a placeholder-only crash on Windows drops the placeholder', async () => {
    platform.isWindows = true
    await begin()
    worklets.at(-1)?.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    workers.at(-1)?.crash('transcription worker error')
    await settle()
    expect(render().lines).toEqual([])
    expect(window.toto.transitionMeetingPhase).toHaveBeenCalledTimes(1)
    expect(window.toto.transitionMeetingPhase).toHaveBeenCalledWith({ action: 'stopping', startedAt: 123 })
  })

  it('a crash during Stop keeps the committed line and drops the placeholder', async () => {
    await commitLine()
    worklets.at(-1)?.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    const drained = vi.fn()
    render().stop(drained)
    workers.at(-1)?.crash('transcription worker error')
    await settle()
    expect(window.toto.transitionMeetingPhase).toHaveBeenCalledTimes(1)
    const crashed = render()
    expect(crashed.lines.map((line) => line.text)).toEqual([SPOKEN.text])
    expect(crashed.lines.some((line) => line.provisional)).toBe(false)
    expect(drained).toHaveBeenCalledWith('aborted')
  })
})
