/**
 * Pins today's observable useListen behavior, plus the MF-2 and A2-6 failures.
 * The hook runs against a fake Web Audio and window.toto boundary.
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
import { QUIT_DRAIN_CAP_MS, drainWithCap } from './quit-flush'
import { revokedCaptureMessage } from './listen-notes'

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

function emitRevoke(reason: MeetingMicCaptureRevoked['reason'], startedAt: number): void {
  const event = { captureId: 'cap', startedAt, reason } as MeetingMicCaptureRevoked
  for (const listener of revocationListeners) listener(event)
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

describe('useListen characterization', () => {
  it.each(['mic', 'system', 'both'] as const)('starts %s capture after admission', async (source) => {
    const api = await begin(source)
    expect(render().listening).toBe(true)
    expect(render().capturing).toBe(true)
    expect(tracks.filter((track) => track.kind === 'mic')).toHaveLength(source === 'system' ? 0 : 1)
    expect(tracks.filter((track) => track.kind === 'system')).toHaveLength(source === 'mic' ? 0 : 1)
    expect(worklets.length).toBeGreaterThan(0)
    api.stop()
  })

  it('starts system-only capture after admission and opens no microphone', async () => {
    await begin('system')
    expect(render().admitted).toBe(true)
    expect(render().phase).toBe('capturing')
    expect(render().capturing).toBe(true)
    expect(tracks.filter((track) => track.kind === 'system')).toHaveLength(1)
    expect(tracks.filter((track) => track.kind === 'mic')).toHaveLength(0)
  })

  it('starts both sources after admission and opens each track once', async () => {
    await begin('both')
    expect(render().admitted).toBe(true)
    expect(render().phase).toBe('capturing')
    expect(render().capturing).toBe(true)
    expect(tracks.filter((track) => track.kind === 'mic')).toHaveLength(1)
    expect(tracks.filter((track) => track.kind === 'system')).toHaveLength(1)
  })

  it.each(['parakeet', 'whisper', 'apple', 'cloud'] as const)('opens one %s session', async (engine) => {
    await begin('mic', engine)
    expect(render(engine).listening).toBe(true)
    expect(tracks.filter((track) => track.kind === 'mic')).toHaveLength(1)
  })

  it('opens a broker session and a second click does not open another capture', async () => {
    const api = render('parakeet', true)
    const first = api.start('mic', 'fast', 'cloud', 'English', 123, brokerConsent)
    const second = api.start('mic', 'fast', 'cloud', 'English', 123, brokerConsent)
    await first
    await second
    await settle()
    expect(tracks.filter((track) => track.kind === 'mic')).toHaveLength(1)
    expect(window.toto.cloudSpeechStart).toHaveBeenCalledTimes(1)
  })

  it('fails closed when main denies admission and opens no track', async () => {
    vi.mocked(window.toto.setListeningState).mockResolvedValueOnce(false)
    const api = render()
    await api.start('mic', 'fast', 'parakeet', 'English', 123)
    await settle()
    expect(render().listening).toBe(false)
    expect(render().capturing).toBe(false)
    expect(tracks).toHaveLength(0)
  })

  it('drains a sealed worklet and tells setListeningState to stop', async () => {
    const api = await begin('mic')
    const drained = vi.fn()
    api.stop(drained)
    await settle()
    expect(drained).toHaveBeenCalledWith('drained')
    expect(window.toto.setListeningState).toHaveBeenCalledWith(false, 123)
    expect(render().listening).toBe(false)
  })

  it('joins a second stop callback onto the same drain', async () => {
    const api = await begin('mic')
    const first = vi.fn()
    const second = vi.fn()
    api.stop(first)
    api.stop(second)
    await settle()
    expect(first).toHaveBeenCalledWith('drained')
    expect(second).toHaveBeenCalledWith('drained')
  })

  it('pauses by suspending the context and resumes without closing the track', async () => {
    const api = await begin('mic')
    const track = tracks[0]
    api.pause()
    await vi.advanceTimersByTimeAsync(200)
    await settle()
    expect(contexts[0]?.state).toBe('suspended')
    expect(window.toto.transitionMeetingPhase).toHaveBeenCalledWith({ action: 'pause', startedAt: 123 })
    expect(render().paused).toBe(true)
    expect(track.stop).not.toHaveBeenCalled()
    render().resume()
    expect(contexts[0]?.state).toBe('running')
    expect(render().paused).toBe(false)
    expect(track.stop).not.toHaveBeenCalled()
  })

  it('does nothing when pause runs before main admits the meeting', async () => {
    let releaseAdmission: (admitted: boolean) => void = () => undefined
    vi.mocked(window.toto.setListeningState).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseAdmission = resolve
        })
    )
    const pending = render().start('mic', 'fast', 'parakeet', 'English', 515)
    await settle()
    expect(render().phase).toBe('admitting')
    expect(render().admitted).toBe(false)
    render().pause()
    await vi.advanceTimersByTimeAsync(500)
    await settle()
    expect(render().phase).toBe('admitting')
    expect(render().paused).toBe(false)
    expect(render().listening).toBe(false)
    expect(window.toto.transitionMeetingPhase).not.toHaveBeenCalled()
    expect(contexts.every((ctx) => ctx.state !== 'suspended')).toBe(true)
    releaseAdmission(true)
    await pending
    await settle()
    expect(render().admitted).toBe(true)
    expect(render().listening).toBe(true)
  })

  it('ignores a null-clock idle from main while the session is still admitting', async () => {
    let releaseAdmission: (admitted: boolean) => void = () => undefined
    vi.mocked(window.toto.setListeningState).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseAdmission = resolve
        })
    )
    const pending = render().start('mic', 'fast', 'parakeet', 'English', 515)
    await settle()
    expect(render().phase).toBe('admitting')
    emitPhase({ phase: 'idle', startedAt: null, generation: 12, endedBy: null })
    expect(render().phase).toBe('admitting')
    expect(render().listening).toBe(false)
    releaseAdmission(true)
    await pending
    await settle()
    expect(render().admitted).toBe(true)
    expect(render().capturing).toBe(true)
  })

  it('follows a main idle snapshot when the renderer epoch is ahead of main generation', async () => {
    await begin('mic', 'parakeet', 20)
    await render().start('mic', 'fast', 'parakeet', 'English', 20)
    await settle()
    expect(render().phase).toBe('capturing')
    emitPhase({
      phase: 'idle',
      startedAt: null,
      generation: 1,
      endedBy: { reason: 'screen-locked', startedAt: 20 }
    })
    expect(render().phase).toBe('idle')
    expect(render().listening).toBe(false)
    expect(render().endedBy).toEqual({ reason: 'screen-locked', startedAt: 20 })
  })

  it.each(['screen-locked', 'system-suspend', 'sign-out'] as const)(
    'revokes capture for %s and records endedBy',
    async (reason) => {
      platform.isWindows = reason === 'system-suspend'
      await begin('mic', 'parakeet', 321)
      emitRevoke(reason, 321)
      const api = render()
      expect(api.endedBy).toEqual({ reason, startedAt: 321 })
      expect(api.listening).toBe(false)
      expect(api.error).toBe(revokedCaptureMessage(reason, reason === 'system-suspend'))
      expect(tracks[0]?.stop).toHaveBeenCalled()
    }
  )

  it('ignores a user-stop revoke so the normal drain can finish', async () => {
    const api = await begin('mic', 'parakeet', 44)
    const drained = vi.fn()
    api.stop(drained)
    emitRevoke('user-stop', 44)
    await settle()
    expect(drained).toHaveBeenCalledWith('drained')
    expect(render().endedBy).toBeNull()
  })

  it('recovers a live microphone after devicechange', async () => {
    await begin('mic')
    expect(tracks).toHaveLength(1)
    tracks[0].readyState = 'ended'
    tracks[0].onended?.()
    for (const listener of mediaListeners.get('devicechange') ?? []) listener()
    await vi.advanceTimersByTimeAsync(1_000)
    await settle()
    expect(tracks.length).toBeGreaterThan(1)
  })

  it('notes a silent system channel and a broker device failure', async () => {
    await begin('system')
    await vi.advanceTimersByTimeAsync(20_000)
    await settle()
    expect(render().error).toBeTruthy()
    const broker = await begin('mic', 'parakeet', 77, true)
    const live = tracks.at(-1)
    live!.readyState = 'ended'
    live!.onended?.()
    await settle()
    expect(broker.error ?? render('parakeet', true).error).toBeTruthy()
  })

  it('aborts stop after a worker crash without clearing the crash error', async () => {
    const api = await begin('mic', 'whisper')
    const worker = workers.at(-1)
    if (!worker) throw new Error('missing worker')
    worker.crash('decoder crashed')
    await settle()
    const crashed = render('whisper')
    expect(crashed.error).toContain('decoder crashed')
    expect(crashed.listening).toBe(false)
    const cb = vi.fn()
    crashed.stop(cb)
    expect(cb).toHaveBeenCalledWith('aborted')
    expect(render('whisper').error).toContain('decoder crashed')
  })

  it('resolves quit flush when the drain settles', async () => {
    const api = await begin('mic')
    let resolved = false
    const pending = drainWithCap(api.stop, QUIT_DRAIN_CAP_MS).then(() => {
      resolved = true
    })
    await settle()
    await pending
    expect(resolved).toBe(true)
  })
})

describe('MF-2 force revoke must not drop the next stop callback', () => {
  it('invokes stop synchronously with revoked and lets the next start succeed', async () => {
    const api = await begin('mic', 'parakeet', 555)
    emitRevoke('screen-locked', 555)
    const cb = vi.fn()
    const started = Date.now()
    api.stop(cb)
    expect(cb).toHaveBeenCalledWith('revoked')
    let resolved = false
    const pending = drainWithCap((done) => render().stop(done), QUIT_DRAIN_CAP_MS).then(() => {
      resolved = true
    })
    await Promise.resolve()
    expect(resolved).toBe(true)
    expect(Date.now() - started).toBeLessThan(50)
    await pending
    const again = render()
    await again.start('mic', 'fast', 'parakeet', 'English', 556)
    await settle()
    expect(render().listening).toBe(true)
    expect(render().capturing).toBe(true)
  })
})

describe('A2-6 broker stop callbacks survive supersede', () => {
  it('flushes the pending stop with aborted and ignores the late controller result', async () => {
    await begin('mic', 'parakeet', 808, true)
    holdFinish = true
    finishWait = new Promise((resolve) => {
      releaseFinish = resolve
    })
    const cb = vi.fn()
    render('parakeet', true).stop(cb)
    await settle()
    expect(cb).not.toHaveBeenCalled()
    const replacement = render('parakeet', true)
    await replacement.start('mic', 'fast', 'cloud', 'English', 809, brokerConsent)
    await settle()
    expect(cb).toHaveBeenCalledWith('aborted')
    releaseFinish()
    await settle()
    expect(render('parakeet', true).listening).toBe(true)
    expect(cb).toHaveBeenCalledTimes(1)
  })

  it('aborts each pending broker stop when start supersedes twice', async () => {
    await begin('mic', 'parakeet', 1, true)
    holdFinish = true
    finishWait = new Promise((resolve) => {
      releaseFinish = resolve
    })
    const first = vi.fn()
    render('parakeet', true).stop(first)
    await settle()
    await render('parakeet', true).start('mic', 'fast', 'cloud', 'English', 2, brokerConsent)
    await settle()
    expect(first).toHaveBeenCalledWith('aborted')
    releaseFinish()
    await settle()
    holdFinish = true
    finishWait = new Promise((resolve) => {
      releaseFinish = resolve
    })
    const second = vi.fn()
    render('parakeet', true).stop(second)
    await settle()
    await render('parakeet', true).start('mic', 'fast', 'cloud', 'English', 3, brokerConsent)
    await settle()
    expect(second).toHaveBeenCalledWith('aborted')
    releaseFinish()
    await settle()
    expect(render('parakeet', true).listening).toBe(true)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('revokes a broker stop that has not finished sealing', async () => {
    await begin('mic', 'parakeet', 9, true)
    holdFinish = true
    finishWait = new Promise((resolve) => {
      releaseFinish = resolve
    })
    const pending = vi.fn()
    render('parakeet', true).stop(pending)
    await settle()
    expect(pending).not.toHaveBeenCalled()
    emitRevoke('sign-out', 9)
    expect(pending).toHaveBeenCalledWith('revoked')
    const followUp = vi.fn()
    render('parakeet', true).stop(followUp)
    expect(followUp).toHaveBeenCalledWith('revoked')
    releaseFinish()
    await settle()
    expect(render('parakeet', true).listening).toBe(false)
    expect(render('parakeet', true).error).toContain('sign-in ended')
  })
})

describe('listen phase edges', () => {
  it('revokes during admission and does not open a track', async () => {
    let releaseAdmission: (admitted: boolean) => void = () => undefined
    vi.mocked(window.toto.setListeningState).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseAdmission = resolve
        })
    )
    const starting = render().start('mic', 'fast', 'parakeet', 'English', 4242)
    await settle()
    emitRevoke('screen-locked', 4242)
    const cb = vi.fn()
    render().stop(cb)
    expect(cb).toHaveBeenCalledWith('revoked')
    releaseAdmission(true)
    await starting
    await settle()
    expect(tracks).toHaveLength(0)
    expect(render().listening).toBe(false)
    expect(render().error).toContain('Mac locked')
  })

  it('a revoke observer that calls stop again still settles revoked', async () => {
    await begin('mic', 'parakeet', 90)
    const nested = vi.fn()
    render().stop(() => {
      render().stop(nested)
    })
    emitRevoke('screen-locked', 90)
    expect(nested).toHaveBeenCalledWith('revoked')
    expect(render().phase).toBe('idle')
    expect(render().listening).toBe(false)
  })

  it('does not abort a successor broker stop when the old finish settles', async () => {
    await begin('mic', 'parakeet', 808, true)
    holdFinish = true
    finishWait = new Promise((resolve) => {
      releaseFinish = resolve
    })
    const first = vi.fn()
    render('parakeet', true).stop(first)
    await settle()
    await render('parakeet', true).start('mic', 'fast', 'cloud', 'English', 809, brokerConsent)
    await settle()
    expect(first).toHaveBeenCalledWith('aborted')
    const second = vi.fn()
    render('parakeet', true).stop(second)
    await settle()
    expect(second).not.toHaveBeenCalled()
    releaseFinish()
    for (let i = 0; i < 6; i++) await settle()
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledWith('drained')
    expect(render('parakeet', true).listening).toBe(false)
  })

  it('revokes a paused capture and returns the next stop immediately', async () => {
    await begin('mic', 'parakeet', 77)
    render().pause()
    await vi.advanceTimersByTimeAsync(200)
    await settle()
    expect(render().paused).toBe(true)
    emitRevoke('system-suspend', 77)
    const cb = vi.fn()
    const started = Date.now()
    render().stop(cb)
    expect(cb).toHaveBeenCalledWith('revoked')
    expect(Date.now() - started).toBeLessThan(50)
    expect(render().paused).toBe(false)
    expect(render().error).toContain('went to sleep')
  })

  it('keeps draining when one stop observer throws', async () => {
    await begin('mic')
    const bad = vi.fn(() => {
      throw new Error('observer failed')
    })
    const good = vi.fn()
    render().stop(bad)
    render().stop(good)
    await settle()
    expect(bad).toHaveBeenCalledWith('drained')
    expect(good).toHaveBeenCalledWith('drained')
  })

  it('drains an empty transcript', async () => {
    await begin('mic')
    expect(render().getLines()).toEqual([])
    const cb = vi.fn()
    render().stop(cb)
    await settle()
    expect(cb).toHaveBeenCalledWith('drained')
    expect(render().getLines()).toEqual([])
    expect(render().listening).toBe(false)
  })

  it('names Mac and PC in the forced-stop copy', () => {
    expect(revokedCaptureMessage('screen-locked', false)).toBe('Listening stopped when your Mac locked.')
    expect(revokedCaptureMessage('screen-locked', true)).toBe('Listening stopped when your PC locked.')
    expect(revokedCaptureMessage('system-suspend', false)).toBe('Listening stopped when your Mac went to sleep.')
    expect(revokedCaptureMessage('system-suspend', true)).toBe('Listening stopped when your PC went to sleep.')
  })
})
