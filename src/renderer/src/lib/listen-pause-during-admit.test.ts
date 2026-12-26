/**
 * Pause while Listen is still opening, and pause effects when main publishes paused first.
 * The hook runs against the same fake Web Audio and window.toto boundary as the characterization suite.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLOUD_SPEECH_FULL_FRAME_BYTES,
  CLOUD_SPEECH_MAX_PENDING_AUDIO_MS,
  CLOUD_SPEECH_MAX_PENDING_BYTES,
  CLOUD_SPEECH_MAX_PENDING_FRAMES,
  type CloudSpeechEvent,
  type CloudSpeechFinishRequest,
  type CloudSpeechStartRequest
} from '@shared/cloud-speech'
import type { Track } from '@shared/contracts/speech'
import type { MeetingMicCaptureRevoked } from '@shared/ipc'
import type { MeetingPhaseSnapshot } from '@shared/meeting-phase'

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

type WorkletMessage = {
  type?: string
  requestId?: string
  finalSequence?: number
  finalSampleOffset?: number
  audio?: Float32Array
  partial?: boolean
}
class FakeWorklet {
  readonly posted: unknown[] = []
  port = {
    onmessage: null as ((event: MessageEvent<WorkletMessage>) => void) | null,
    listeners: new Set<(event: MessageEvent<WorkletMessage>) => void>(),
    addEventListener: (_type: string, listener: (event: MessageEvent<WorkletMessage>) => void) => {
      this.port.listeners.add(listener)
    },
    removeEventListener: (_type: string, listener: (event: MessageEvent<WorkletMessage>) => void) => {
      this.port.listeners.delete(listener)
    },
    close: vi.fn(),
    start: vi.fn(),
    postMessage: (message: unknown): void => {
      this.posted.push(message)
      if (!message || typeof message !== 'object' || (message as { type?: string }).type !== 'seal-and-flush') return
      const requestId = String((message as { requestId?: unknown }).requestId ?? '')
      queueMicrotask(() => {
        const event = {
          data: { type: 'flush-ack', requestId, finalSequence: 0, finalSampleOffset: 0 }
        } as MessageEvent<WorkletMessage>
        this.port.onmessage?.(event)
        for (const listener of this.port.listeners) listener(event)
      })
    }
  }
  constructor() {
    worklets.push(this)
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
  crash(message: string): void {
    this.onerror?.({ message } as ErrorEvent)
  }
}

type FakeTrack = {
  stop: ReturnType<typeof vi.fn>
  onended: (() => void) | null
  readyState: string
  applyConstraints: () => Promise<void>
  kind: 'mic' | 'system'
}
let worklets: FakeWorklet[] = []
let contexts: FakeContext[] = []
let workers: FakeWorker[] = []
let tracks: FakeTrack[] = []
let mediaListeners = new Map<string, Set<() => void>>()
let revocationListeners = new Set<(event: MeetingMicCaptureRevoked) => void>()
let phaseListeners = new Set<(snapshot: MeetingPhaseSnapshot) => void>()
let holdFinish = false
let finishWait: Promise<void> = Promise.resolve()
let releaseFinish: () => void = () => undefined
let inputSessionCounter = 0

function makeStream(kind: 'mic' | 'system'): MediaStream {
  const track: FakeTrack = {
    stop: vi.fn(),
    onended: null,
    readyState: 'live',
    applyConstraints: async () => undefined,
    kind
  }
  tracks.push(track)
  return { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream
}

function emitPhase(snapshot: MeetingPhaseSnapshot): void {
  for (const listener of phaseListeners) listener(snapshot)
}

const { useListen } = await import('./listen')
type ListenApi = ReturnType<typeof useListen>
type Engine = 'parakeet' | 'whisper' | 'apple' | 'cloud'

const brokerSpeech = { transport: 'broker-v1', engine: 'deepgram-nova3' } as const
const brokerConsent = {
  engine: 'deepgram-nova3',
  requestedTracks: ['microphone'] as Track[],
  disclosureVersion: 'cloud-speech-v1' as const
}

function render(engine: Engine = 'parakeet', broker = false): ListenApi {
  host.beginRender()
  return useListen(
    undefined,
    undefined,
    undefined,
    '',
    undefined,
    broker ? 'cloud' : engine,
    'fast',
    engine === 'cloud' && !broker ? { managed: true, inferenceMode: 'cloud-only', summaryOnly: false } : undefined,
    engine === 'cloud' && !broker ? 'cloudflare-nova3' : undefined,
    undefined,
    broker ? brokerSpeech : undefined
  )
}

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

async function begin(
  source: 'mic' | 'system' | 'both',
  engine: Engine = 'parakeet',
  startedAt = 123,
  broker = false
): Promise<ListenApi> {
  const api = render(engine, broker)
  await api.start(source, 'fast', broker ? 'cloud' : engine, 'English', startedAt, broker ? brokerConsent : undefined)
  await settle()
  if (engine === 'whisper') workers.at(-1)?.onmessage?.({ data: { type: 'ready' } } as MessageEvent)
  return api
}

beforeEach(() => {
  platform.isWindows = false
  host.reset()
  worklets = []
  contexts = []
  workers = []
  tracks = []
  mediaListeners = new Map()
  revocationListeners = new Set()
  phaseListeners = new Set()
  holdFinish = false
  finishWait = Promise.resolve()
  releaseFinish = () => undefined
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
      parakeetFeed: vi.fn(async () => ({ text: 'hello', name: undefined })),
      appleSpeechFeed: vi.fn(async () => ({ text: 'hello', name: undefined })),
      asrBundled: vi.fn(async () => true),
      speakerEmbed: vi.fn(async () => ({})),
      cloudSttStart: vi.fn(async () => ({ ok: true, provider: 'cloudflare-nova3' as const })),
      cloudSttPush: vi.fn(async () => undefined),
      cloudSttStop: vi.fn(async () => ({ timedOut: false })),
      onCloudSttFinal: vi.fn(() => () => undefined),
      onCloudSttError: vi.fn(() => () => undefined),
      onCloudSttTrackRecovered: vi.fn(() => () => undefined),
      cloudSttUpdateLang: vi.fn(async () => undefined),
      cloudSpeechCapability: vi.fn(async () => ({
        disclosureVersion: 'cloud-speech-v1' as const,
        selected: { engine: 'deepgram-nova3', routeId: 'deepgram-via-gateway', modelId: 'nova-3' },
        allowed: [{ engine: 'deepgram-nova3', routeId: 'deepgram-via-gateway', modelId: 'nova-3' }],
        ready: true,
        refusal: null
      })),
      cloudSpeechStart: vi.fn(async (request: CloudSpeechStartRequest) => ({
        ok: true as const,
        captureId: request.captureId,
        captureGeneration: request.capture.generation,
        engine: request.capture.engine,
        streams: request.capture.capturedTracks.map((track) => ({ track, streamEpoch: request.capture.generation })),
        limits: {
          frameBytes: CLOUD_SPEECH_FULL_FRAME_BYTES,
          maxPendingFrames: CLOUD_SPEECH_MAX_PENDING_FRAMES,
          maxPendingBytes: CLOUD_SPEECH_MAX_PENDING_BYTES,
          maxPendingAudioMs: CLOUD_SPEECH_MAX_PENDING_AUDIO_MS
        }
      })),
      cloudSpeechFrame: vi.fn(async () => ({ ok: true as const })),
      cloudSpeechFinish: vi.fn(async (request: CloudSpeechFinishRequest) => {
        if (holdFinish) await finishWait
        return {
          ok: true as const,
          captureId: request.captureId,
          captureGeneration: request.captureGeneration,
          complete: true,
          reason: 'normal' as const,
          tracks: []
        }
      }),
      cloudSpeechAckCaptureCeiling: vi.fn(async () => ({ ok: true as const })),
      cloudSpeechCancel: vi.fn(async () => ({ ok: true as const, closure: 'confirmed' as const })),
      cloudSpeechStatus: vi.fn(async () => ({ ok: false as const, code: 'CLOSED' as const })),
      onCloudSpeechEvent: vi.fn(
        (_id: string, _generation: number, _cb: (event: CloudSpeechEvent) => void) => () => undefined
      ),
      getPermissions: vi.fn(async () => ({ screenRecording: 'granted' }))
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  })
  vi.stubGlobal('navigator', {
    platform: 'MacIntel',
    onLine: true,
    mediaDevices: {
      getUserMedia: () => Promise.resolve(makeStream('mic')),
      getDisplayMedia: () => Promise.resolve(makeStream('system')),
      addEventListener: (type: string, listener: () => void) => {
        const set = mediaListeners.get(type) ?? new Set()
        set.add(listener)
        mediaListeners.set(type, set)
      },
      removeEventListener: (type: string, listener: () => void) => mediaListeners.get(type)?.delete(listener)
    }
  })
  vi.stubGlobal('AudioContext', FakeContext)
  vi.stubGlobal('AudioWorkletNode', FakeWorklet)
  vi.stubGlobal('Worker', FakeWorker)
})

afterEach(async () => {
  host.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('pause during admit', () => {
  function holdMicrophone(): { release: () => void } {
    let release: (stream: MediaStream) => void = () => undefined
    navigator.mediaDevices.getUserMedia = () =>
      new Promise((resolve) => {
        release = resolve
      })
    return { release: () => release(makeStream('mic')) }
  }

  async function openAdmittedListen(windows: boolean): Promise<{ release: () => void; pending: Promise<unknown> }> {
    platform.isWindows = windows
    const held = holdMicrophone()
    const pending = render().start('mic', 'fast', 'parakeet', 'English', 515)
    await settle()
    expect(render().phase).toBe('admitting')
    expect(render().admitted).toBe(true)
    expect(render().listening).toBe(true)
    expect(render().capturing).toBe(false)
    return { release: held.release, pending }
  }

  it.each([
    ['macOS', false],
    ['Windows', true]
  ] as const)('keeps a pause asked during admit on %s after the microphone opens', async (_label, windows) => {
    const calls: string[] = []
    vi.mocked(window.toto.transitionMeetingPhase).mockImplementation(async (request) => {
      calls.push(request.action)
      return calls.filter((action) => action === 'pause').length >= 2
    })
    const { release, pending } = await openAdmittedListen(windows)
    render().pause()
    await settle()
    expect(render().phase).toBe('admitting')
    expect(render().paused).toBe(false)
    expect(calls).not.toContain('pause')
    release()
    await pending
    await settle()
    expect(render().phase).toBe('capturing')
    expect(render().paused).toBe(false)
    expect(calls.filter((action) => action === 'pause')).toHaveLength(1)
    expect(contexts[0]?.state).toBe('suspended')
    emitPhase({ phase: 'capturing', startedAt: 515, generation: 4, endedBy: null })
    await settle()
    await vi.advanceTimersByTimeAsync(200)
    expect(render().phase).toBe('paused')
    expect(render().paused).toBe(true)
    expect(contexts[0]?.state).toBe('suspended')
    expect(tracks[0]?.stop).not.toHaveBeenCalled()
    emitPhase({ phase: 'capturing', startedAt: 515, generation: 5, endedBy: null })
    await settle()
    expect(render().phase).toBe('paused')
    expect(contexts[0]?.state).toBe('suspended')
    expect(calls.filter((action) => action === 'pause')).toHaveLength(2)
  })

  async function pauseWhileCapturing(startedAt: number, answer: () => boolean | Promise<boolean>): Promise<void> {
    vi.mocked(window.toto.transitionMeetingPhase).mockImplementation(async () => await answer())
    const api = await begin('mic', 'parakeet', startedAt)
    api.pause()
    await settle()
    expect(render().phase).toBe('capturing')
    expect(render().paused).toBe(false)
    emitPhase({ phase: 'capturing', startedAt, generation: 2, endedBy: null })
    await settle()
    expect(render().paused).toBe(false)
    expect(render().phase).toBe('capturing')
  }

  it('does not commit pause when main refuses', async () => {
    await pauseWhileCapturing(123, () => false)
    expect(contexts[0]?.state).toBe('running')
  })

  it('does not commit pause when the phase call throws', async () => {
    await pauseWhileCapturing(124, () => Promise.reject(new Error('phase ipc failed')))
  })

  it('does not commit pause when main returns a non-boolean', async () => {
    await pauseWhileCapturing(125, () => 'true' as unknown as boolean)
    expect(contexts[0]?.state).toBe('running')
  })

  it('does not commit pause when main returns nothing', async () => {
    await pauseWhileCapturing(128, () => undefined as unknown as boolean)
    expect(contexts[0]?.state).toBe('running')
  })

  it('does not commit a pause whose main answer never arrives', async () => {
    const api = await begin('mic', 'parakeet', 126)
    vi.mocked(window.toto.transitionMeetingPhase).mockImplementationOnce(() => new Promise<boolean>(() => undefined))
    api.pause()
    await vi.advanceTimersByTimeAsync(8000)
    await settle()
    expect(render().paused).toBe(false)
    expect(render().phase).toBe('capturing')
    expect(contexts.at(-1)?.state).toBe('running')
  })

  it('ignores a late pause acceptance after Stop', async () => {
    const api = await begin('mic', 'parakeet', 127)
    let accept = (_value: boolean): void => undefined
    vi.mocked(window.toto.transitionMeetingPhase).mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          accept = resolve
        })
    )
    api.pause()
    await settle()
    expect(render().paused).toBe(false)
    const stopped = vi.fn()
    render().stop(stopped)
    await settle()
    accept(true)
    await settle()
    expect(render().paused).toBe(false)
    expect(render().listening).toBe(false)
    expect(stopped).toHaveBeenCalledWith('drained')
  })

  it('retries a pause when capturing is reported while the first answer is still pending', async () => {
    const api = await begin('mic', 'parakeet', 130)
    const pending: Array<(value: boolean) => void> = []
    let pauses = 0
    vi.mocked(window.toto.transitionMeetingPhase).mockImplementation((request) => {
      if (request.action !== 'pause') return Promise.resolve(true)
      pauses += 1
      if (pauses === 1) {
        return new Promise<boolean>((resolve) => {
          pending.push(resolve)
        })
      }
      return Promise.resolve(true)
    })
    api.pause()
    await settle()
    expect(render().phase).toBe('capturing')
    expect(render().paused).toBe(false)
    expect(pauses).toBe(1)
    api.pause()
    await settle()
    expect(pauses).toBe(1)
    emitPhase({ phase: 'capturing', startedAt: 130, generation: 3, endedBy: null })
    await settle()
    expect(pauses).toBe(1)
    expect(render().paused).toBe(false)
    const answer = pending[0]
    if (!answer) throw new Error('pause answer was not armed')
    answer(false)
    await settle()
    await vi.advanceTimersByTimeAsync(200)
    expect(pauses).toBe(2)
    expect(render().phase).toBe('paused')
    expect(render().paused).toBe(true)
    expect(contexts[0]?.state).toBe('suspended')
    emitPhase({ phase: 'capturing', startedAt: 130, generation: 4, endedBy: null })
    await settle()
    expect(render().phase).toBe('paused')
    expect(contexts[0]?.state).toBe('suspended')
    expect(pauses).toBe(2)
  })

  it('retries a timed-out pause when main later reports capturing', async () => {
    const api = await begin('mic', 'parakeet', 131)
    let accept = (_value: boolean): void => undefined
    let pauses = 0
    vi.mocked(window.toto.transitionMeetingPhase).mockImplementation((request) => {
      if (request.action !== 'pause') return Promise.resolve(true)
      pauses += 1
      if (pauses === 1) {
        return new Promise<boolean>((resolve) => {
          accept = resolve
        })
      }
      return Promise.resolve(true)
    })
    api.pause()
    await vi.advanceTimersByTimeAsync(8000)
    await settle()
    expect(render().paused).toBe(false)
    expect(render().phase).toBe('capturing')
    expect(contexts[0]?.state).toBe('running')
    accept(true)
    await settle()
    expect(render().paused).toBe(false)
    expect(pauses).toBe(1)
    emitPhase({ phase: 'capturing', startedAt: 131, generation: 3, endedBy: null })
    await settle()
    await vi.advanceTimersByTimeAsync(200)
    expect(pauses).toBe(2)
    expect(render().phase).toBe('paused')
    expect(render().paused).toBe(true)
    expect(contexts[0]?.state).toBe('suspended')
  })

  it('drops an admit pause when Stop happens before the microphone opens', async () => {
    const calls: string[] = []
    vi.mocked(window.toto.transitionMeetingPhase).mockImplementation(async (request) => {
      calls.push(request.action)
      return true
    })
    const { release, pending } = await openAdmittedListen(false)
    render().pause()
    await settle()
    expect(render().phase).toBe('admitting')
    expect(render().paused).toBe(false)
    const stopped = vi.fn()
    render().stop(stopped)
    await settle()
    release()
    await pending
    await settle()
    expect(render().paused).toBe(false)
    expect(render().listening).toBe(false)
    expect(stopped).toHaveBeenCalledWith('drained')
    expect(calls).not.toContain('pause')
    expect(contexts.every((ctx) => ctx.state !== 'suspended')).toBe(true)
  })

  it('suspends when main publishes paused before the pause call resolves', async () => {
    const api = await begin('mic', 'parakeet', 140)
    vi.mocked(window.toto.transitionMeetingPhase).mockImplementation(async (request) => {
      if (request.action === 'pause') {
        emitPhase({ phase: 'paused', startedAt: 140, generation: 2, endedBy: null })
      }
      return true
    })
    api.pause()
    await settle()
    await vi.advanceTimersByTimeAsync(200)
    expect(render().phase).toBe('paused')
    expect(render().paused).toBe(true)
    expect(contexts[0]?.state).toBe('suspended')
    emitPhase({ phase: 'capturing', startedAt: 140, generation: 3, endedBy: null })
    await settle()
    expect(render().phase).toBe('paused')
    expect(contexts[0]?.state).toBe('suspended')
  })

  it('suspends once when main publishes paused and the later capturing snapshot stays paused', async () => {
    const api = await begin('mic', 'parakeet', 143)
    const ctx = contexts[0]
    if (!ctx) throw new Error('missing context')
    let suspends = 0
    const suspend = ctx.suspend.bind(ctx)
    ctx.suspend = async () => {
      suspends += 1
      await suspend()
    }
    vi.mocked(window.toto.transitionMeetingPhase).mockImplementation(async (request) => {
      if (request.action === 'pause') {
        emitPhase({ phase: 'paused', startedAt: 143, generation: 2, endedBy: null })
      }
      return true
    })
    api.pause()
    await settle()
    await vi.advanceTimersByTimeAsync(200)
    expect(suspends).toBe(1)
    expect(ctx.state).toBe('suspended')
    emitPhase({ phase: 'capturing', startedAt: 143, generation: 3, endedBy: null })
    await settle()
    await vi.advanceTimersByTimeAsync(200)
    expect(render().phase).toBe('paused')
    expect(suspends).toBe(1)
    expect(ctx.state).toBe('suspended')
  })

  it('suspends when main publishes paused and then refuses the pause call', async () => {
    const api = await begin('mic', 'parakeet', 142)
    vi.mocked(window.toto.transitionMeetingPhase).mockImplementation(async (request) => {
      if (request.action === 'pause') {
        emitPhase({ phase: 'paused', startedAt: 142, generation: 2, endedBy: null })
        return false
      }
      return true
    })
    api.pause()
    await settle()
    await vi.advanceTimersByTimeAsync(200)
    expect(render().phase).toBe('paused')
    expect(render().paused).toBe(true)
    expect(contexts[0]?.state).toBe('suspended')
  })

  it('suspends when main publishes paused and the pause answer is not a boolean', async () => {
    const api = await begin('mic', 'parakeet', 144)
    vi.mocked(window.toto.transitionMeetingPhase).mockImplementation(async (request) => {
      if (request.action === 'pause') {
        emitPhase({ phase: 'paused', startedAt: 144, generation: 2, endedBy: null })
        return 'true' as unknown as boolean
      }
      return true
    })
    api.pause()
    await settle()
    await vi.advanceTimersByTimeAsync(200)
    expect(render().phase).toBe('paused')
    expect(contexts[0]?.state).toBe('suspended')
  })

  it('runs broker pause effects when main publishes paused before the pause call resolves', async () => {
    const api = await begin('mic', 'parakeet', 150, true)
    vi.mocked(window.toto.transitionMeetingPhase).mockImplementation(async (request) => {
      if (request.action === 'pause') {
        emitPhase({ phase: 'paused', startedAt: 150, generation: 2, endedBy: null })
      }
      return true
    })
    api.pause()
    await settle()
    await vi.advanceTimersByTimeAsync(200)
    await settle()
    expect(vi.mocked(window.toto.cloudSpeechFinish)).toHaveBeenCalledTimes(1)
    expect(render('parakeet', true).error).toBe('Cloud speech could not finish safely before Pause.')
    expect(render('parakeet', true).listening).toBe(false)
  })

  it('suspends when a capturing snapshot arrives before the pause drain', async () => {
    const api = await begin('mic', 'parakeet', 145)
    vi.mocked(window.toto.transitionMeetingPhase).mockImplementation(async (request) => {
      if (request.action === 'pause') {
        emitPhase({ phase: 'paused', startedAt: 145, generation: 2, endedBy: null })
        emitPhase({ phase: 'capturing', startedAt: 145, generation: 3, endedBy: null })
      }
      return true
    })
    api.pause()
    await settle()
    await vi.advanceTimersByTimeAsync(200)
    expect(render().phase).toBe('paused')
    expect(render().paused).toBe(true)
    expect(contexts[0]?.state).toBe('suspended')
  })

  it('suspends when main publishes paused and the pause call times out', async () => {
    const api = await begin('mic', 'parakeet', 141)
    vi.mocked(window.toto.transitionMeetingPhase).mockImplementation((request) => {
      if (request.action === 'pause') {
        emitPhase({ phase: 'paused', startedAt: 141, generation: 2, endedBy: null })
        return new Promise<boolean>(() => undefined)
      }
      return Promise.resolve(true)
    })
    api.pause()
    await settle()
    expect(render().phase).toBe('paused')
    expect(contexts[0]?.state).toBe('running')
    await vi.advanceTimersByTimeAsync(8000)
    await settle()
    await vi.advanceTimersByTimeAsync(200)
    expect(render().paused).toBe(true)
    expect(contexts[0]?.state).toBe('suspended')
    emitPhase({ phase: 'capturing', startedAt: 141, generation: 3, endedBy: null })
    await settle()
    expect(render().phase).toBe('paused')
    expect(contexts[0]?.state).toBe('suspended')
  })
})
