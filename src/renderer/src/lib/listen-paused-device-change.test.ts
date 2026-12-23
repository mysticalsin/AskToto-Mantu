/**
 * Device changes while Listen is paused. These cases render useListen through the
 * same capture doubles as the Stop drain suite: pause, then devicechange, then resume.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type Track } from '@shared/contracts/speech'
import {
  CLOUD_SPEECH_FULL_FRAME_BYTES,
  CLOUD_SPEECH_MAX_PENDING_AUDIO_MS,
  CLOUD_SPEECH_MAX_PENDING_BYTES,
  CLOUD_SPEECH_MAX_PENDING_FRAMES,
  type CloudSpeechEvent,
  type CloudSpeechFinishRequest,
  type CloudSpeechFrame,
  type CloudSpeechStartRequest
} from '@shared/cloud-speech'
import type { ScreenDiagnosis } from '@shared/screen-permission'
import type { MeetingMicCaptureRevoked } from '@shared/ipc'

// keys.ts freezes navigator.platform at import time, before beforeEach can stub the browser. Keep
// each scenario's platform explicit so a Mac permission test cannot silently take Windows's branch.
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
    rerunEffect(index: number): void {
      const registered = effects[index]
      if (!registered) throw new Error(`effect ${index} was not registered`)
      registered.cleanup?.()
      registered.cleanup = registered.run()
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
  sequence?: number
  sampleOffset?: number
  audio?: Float32Array
  sampleRate?: number
  partial?: boolean
}
type SealMode = {
  delayMs: number
  audio?: Float32Array
  acknowledge: boolean
  throwOnPost: boolean
}

let worklets: FakeAudioWorkletNode[] = []
let sealMode: SealMode
let workers: FakeWorker[] = []
let contexts: FakeAudioContext[] = []
let streams: Array<{ kind: 'mic' | 'system'; stream: MediaStream; track: FakeTrack }> = []
let addModuleImpl: () => Promise<void>
let getUserMediaImpl: () => Promise<MediaStream>
let getDisplayMediaImpl: () => Promise<MediaStream>
let getPermissionsImpl: () => Promise<{ screenRecording?: string; screenDiagnosis?: ScreenDiagnosis }>
let failWorkletConstructor = false
let failWorkletConnect = false
/** Native Whisper/ORT constructor stand-in. No microphone and no real addon. */
let failNativeWhisper = false
const WHISPER_RUNTIME_MISSING = 'The optional Whisper runtime is not configured for this package.'
type MediaDeviceListener = () => void
let mediaDeviceListeners = new Map<string, Set<MediaDeviceListener>>()
let cloudSpeechListeners = new Set<(event: CloudSpeechEvent) => void>()
let cloudSpeechStreams = new Map<Track, { generation: number; track: Track; epoch: number }>()
let cloudSpeechLastSequences = new Map<string, number>()
let inputSessionCounter = 0
let meetingGrants: Array<{ captureId: string; startedAt: number; established: boolean }> = []
let revokedMeetingGrantIds = new Set<string>()
let meetingRevocationListeners = new Set<(event: MeetingMicCaptureRevoked) => void>()
let startedTasks = new Set<Promise<void>>()

function trackStarted<T>(task: Promise<T>): Promise<T> {
  let settledTask!: Promise<void>
  settledTask = task
    .then(
      () => undefined,
      () => undefined
    )
    .then(() => {
      startedTasks.delete(settledTask)
    })
  startedTasks.add(settledTask)
  return task
}

function emitMediaDeviceEvent(type: string): void {
  for (const listener of [...(mediaDeviceListeners.get(type) ?? [])]) listener()
}

function cloudSpeechStreamKey(stream: { generation: number; track: Track; epoch: number }): string {
  return `${stream.generation}:${stream.track}:${stream.epoch}`
}

type FakeTrack = {
  stop: ReturnType<typeof vi.fn>
  onended: (() => void) | null
  readyState: string
  applyConstraints: () => Promise<void>
}

function makeStream(kind: 'mic' | 'system'): MediaStream {
  const track: FakeTrack = {
    stop: vi.fn(),
    onended: null,
    readyState: 'live',
    applyConstraints: async () => {}
  }
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track]
  } as unknown as MediaStream
  streams.push({ kind, stream, track })
  return stream
}

class FakeAudioWorkletNode {
  readonly posted: unknown[] = []
  readonly messageListeners = new Set<(event: MessageEvent<WorkletMessage>) => void>()
  port = {
    onmessage: null as ((event: MessageEvent<WorkletMessage>) => void) | null,
    addEventListener: (_type: string, listener: (event: MessageEvent<WorkletMessage>) => void): void => {
      this.messageListeners.add(listener)
    },
    removeEventListener: (_type: string, listener: (event: MessageEvent<WorkletMessage>) => void): void => {
      this.messageListeners.delete(listener)
    },
    close: vi.fn(),
    start: vi.fn(),
    postMessage: (message: unknown): void => {
      this.posted.push(message)
      if (!message || typeof message !== 'object' || (message as { type?: string }).type !== 'seal-and-flush') return
      if (sealMode.throwOnPost) throw new Error('worklet port closed')
      if (!sealMode.acknowledge) return
      const requestId = String((message as { requestId?: unknown }).requestId ?? '')
      setTimeout(() => {
        if (sealMode.audio) this.emit({ audio: sealMode.audio, partial: false })
        this.emit({ type: 'flush-ack', requestId, finalSequence: 0, finalSampleOffset: 0 })
      }, sealMode.delayMs)
    }
  }

  constructor() {
    if (failWorkletConstructor) throw new Error('Synthetic AudioWorkletNode construction failure')
    worklets.push(this)
  }

  emit(message: WorkletMessage): void {
    const event = {
      data: message.audio ? { sampleRate: 16000, ...message } : message
    } as MessageEvent<WorkletMessage>
    this.port.onmessage?.(event)
    for (const listener of this.messageListeners) listener(event)
  }

  connect(): void {
    if (failWorkletConnect) throw new Error('Synthetic AudioWorkletNode connect failure')
  }
  disconnect(): void {}
}

class FakeAudioContext {
  sampleRate = 16000
  state = 'running'
  destination = {}
  onstatechange: (() => void) | null = null
  audioWorklet = { addModule: vi.fn(() => addModuleImpl()) }

  constructor() {
    contexts.push(this)
  }

  createMediaStreamSource(): { connect: () => void; disconnect: () => void } {
    return { connect: () => {}, disconnect: () => {} }
  }

  createGain(): { gain: { value: number }; connect: () => void; disconnect: () => void } {
    return { gain: { value: 1 }, connect: () => {}, disconnect: () => {} }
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
      connect: () => {},
      disconnect: () => {}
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
    if (failNativeWhisper) throw new Error(WHISPER_RUNTIME_MISSING)
    workers.push(this)
  }
  emit(message: {
    type: string
    qualityDegraded?: boolean
    engine?: 'wasm' | 'webgpu'
    text?: string
    speaker?: 'you' | 'them'
    message?: string
  }): void {
    this.onmessage?.({ data: message } as MessageEvent)
  }
  crash(message: string): void {
    this.onerror?.({ message } as ErrorEvent)
  }
}

const { useListen } = await import('./listen')
type ListenApi = ReturnType<typeof useListen>
type Engine = 'parakeet' | 'whisper' | 'apple' | 'cloud'
type EnterpriseLive = Parameters<typeof useListen>[7]

const cloudOnlyProfile: NonNullable<EnterpriseLive> = {
  managed: true,
  inferenceMode: 'cloud-only',
  summaryOnly: false
}

function renderWithEnterprise(engine: Engine, enterpriseLive?: EnterpriseLive): ListenApi {
  host.beginRender()
  const api = useListen(
    undefined,
    undefined,
    undefined,
    '',
    undefined,
    engine,
    'fast',
    enterpriseLive,
    engine === 'cloud' ? 'cloudflare-nova3' : undefined
  )
  return {
    ...api,
    start: (...args: Parameters<ListenApi['start']>) => trackStarted(api.start(...args))
  }
}

function render(engine: Engine = 'parakeet'): ListenApi {
  return renderWithEnterprise(engine, engine === 'cloud' ? cloudOnlyProfile : undefined)
}

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

beforeEach(() => {
  platform.isWindows = false
  host.reset()
  worklets = []
  workers = []
  contexts = []
  streams = []
  cloudSpeechListeners = new Set()
  cloudSpeechStreams = new Map()
  cloudSpeechLastSequences = new Map()
  inputSessionCounter = 0
  meetingGrants = []
  revokedMeetingGrantIds = new Set()
  meetingRevocationListeners = new Set()
  sealMode = { delayMs: 0, acknowledge: true, throwOnPost: false }
  addModuleImpl = async () => {}
  getUserMediaImpl = async () => makeStream('mic')
  getDisplayMediaImpl = async () => makeStream('system')
  getPermissionsImpl = async () => ({ screenRecording: 'denied' })
  mediaDeviceListeners = new Map()
  startedTasks = new Set()
  failWorkletConstructor = false
  failWorkletConnect = false
  failNativeWhisper = false
  vi.useFakeTimers()
  vi.setSystemTime(1_700_000_000_000)

  vi.stubGlobal('window', {
    toto: {
      getInputSessionContext: vi.fn(async () => ({ authSessionGeneration: 1, contextRevision: 1 })),
      startInputSession: vi.fn(
        async (
          input: { source: string; purpose: string; activation: string },
          context: { authSessionGeneration: number; contextRevision: number }
        ) => ({
          ok: true as const,
          lease: {
            sessionId: (++inputSessionCounter).toString(16).padStart(48, '0'),
            source: input.source,
            purpose: input.purpose,
            activation: input.activation,
            authSessionGeneration: context.authSessionGeneration,
            contextRevision: context.contextRevision,
            revision: 1,
            startedAt: Date.now(),
            actionAuthority: false
          }
        })
      ),
      confirmInputSession: vi.fn(async () => true),
      stopInputSession: vi.fn(async () => ({ ok: true as const })),
      onInputSessionRevoked: vi.fn(() => () => {}),
      meetingMicAdmission: vi.fn(async (startedAt: number) => {
        const grant = {
          captureId: `00000000-0000-4000-8000-${(++inputSessionCounter).toString(16).padStart(12, '0')}`,
          startedAt,
          established: false
        }
        meetingGrants.push(grant)
        return { captureId: grant.captureId, startedAt: grant.startedAt }
      }),
      confirmMeetingMicCapture: vi.fn(async (captureId: string, startedAt: number) => {
        const grant = meetingGrants.find(
          (candidate) => candidate.captureId === captureId && candidate.startedAt === startedAt
        )
        if (!grant || revokedMeetingGrantIds.has(captureId)) return false
        grant.established = true
        return true
      }),
      releaseMeetingMicCapture: vi.fn(async () => true),
      onMeetingMicCaptureRevoked: vi.fn((listener: (event: MeetingMicCaptureRevoked) => void) => {
        meetingRevocationListeners.add(listener)
        return () => meetingRevocationListeners.delete(listener)
      }),
      hide: vi.fn(async () => {
        for (const grant of meetingGrants) {
          if (grant.established || revokedMeetingGrantIds.has(grant.captureId)) continue
          revokedMeetingGrantIds.add(grant.captureId)
          const event: MeetingMicCaptureRevoked = {
            captureId: grant.captureId,
            startedAt: grant.startedAt,
            reason: 'window-hidden'
          }
          for (const listener of meetingRevocationListeners) listener(event)
        }
      }),
      setListeningState: vi.fn(async (_listening: boolean, _startedAt?: number) => true),
      transitionMeetingPhase: vi.fn(async () => true),
      armAudio: vi.fn(async () => {}),
      parakeetStatus: vi.fn(async () => ({ ready: true, addonError: null })),
      parakeetEnsure: vi.fn(async () => ({ ok: true })),
      onParakeetProgress: () => () => {},
      parakeetFeed: vi.fn(async () => ({ text: '', name: undefined })),
      appleSpeechFeed: vi.fn(async () => ({ text: '', name: undefined })),
      asrBundled: vi.fn(async () => true),
      speakerEmbed: vi.fn(async () => ({})),
      cloudSttStart: vi.fn(async () => ({ ok: true, provider: 'cloudflare-nova3' as const })),
      cloudSttPush: vi.fn(async () => {}),
      cloudSttStop: vi.fn(async () => ({ timedOut: false })),
      onCloudSttFinal: vi.fn(() => () => {}),
      onCloudSttError: vi.fn(() => () => {}),
      onCloudSttTrackRecovered: vi.fn(() => () => {}),
      cloudSttUpdateLang: vi.fn(async () => {}),
      cloudSpeechCapability: vi.fn(async () => ({
        disclosureVersion: 'cloud-speech-v1' as const,
        selected: { engine: 'deepgram-nova3', routeId: 'deepgram-via-gateway', modelId: 'nova-3' },
        allowed: [{ engine: 'deepgram-nova3', routeId: 'deepgram-via-gateway', modelId: 'nova-3' }],
        ready: true,
        refusal: null
      })),
      cloudSpeechStart: vi.fn(async (request: CloudSpeechStartRequest) => {
        const streams = request.capture.capturedTracks.map((track) => ({
          generation: request.capture.generation,
          track,
          epoch: request.capture.generation
        }))
        cloudSpeechStreams = new Map(streams.map((stream) => [stream.track, stream]))
        cloudSpeechLastSequences = new Map()
        return {
          ok: true as const,
          captureId: request.captureId,
          captureGeneration: request.capture.generation,
          engine: request.capture.engine,
          streams: streams.map(({ track, epoch }) => ({ track, streamEpoch: epoch })),
          limits: {
            frameBytes: CLOUD_SPEECH_FULL_FRAME_BYTES,
            maxPendingFrames: CLOUD_SPEECH_MAX_PENDING_FRAMES,
            maxPendingBytes: CLOUD_SPEECH_MAX_PENDING_BYTES,
            maxPendingAudioMs: CLOUD_SPEECH_MAX_PENDING_AUDIO_MS
          }
        }
      }),
      cloudSpeechFrame: vi.fn(async (frame: CloudSpeechFrame) => ({
        ok: true as const,
        captureId: frame.captureId,
        captureGeneration: frame.captureGeneration,
        track: frame.track,
        sequence: frame.sequence,
        nextSequence: frame.sequence + 1,
        nextSampleOffset: frame.sampleOffset + frame.pcm16le.byteLength / 2
      })),
      cloudSpeechFinish: vi.fn(async (request: CloudSpeechFinishRequest) => ({
        ok: true as const,
        captureId: request.captureId,
        captureGeneration: request.captureGeneration,
        complete: true,
        reason: 'normal' as const,
        tracks: request.tracks.map((track) => ({
          stream: cloudSpeechStreams.get(track.track)!,
          lastSequence: cloudSpeechLastSequences.get(cloudSpeechStreamKey(cloudSpeechStreams.get(track.track)!)) ?? 0,
          closeConfirmed: true,
          tail: 'complete' as const,
          reason: 'normal' as const
        }))
      })),
      cloudSpeechAckCaptureCeiling: vi.fn(
        async (request: {
          type: 'capture-ceiling-ack'
          captureId: string
          captureGeneration: number
          ceilingId: string
          tracks: Array<{ track: Track; finalSequence: number; finalSampleOffset: number }>
        }) => ({
          ok: true as const,
          captureId: request.captureId,
          captureGeneration: request.captureGeneration,
          ceilingId: request.ceilingId,
          tracks: request.tracks
        })
      ),
      cloudSpeechCancel: vi.fn(async (identity: { captureId: string; captureGeneration: number }) => ({
        ok: true as const,
        captureId: identity.captureId,
        captureGeneration: identity.captureGeneration,
        closure: 'confirmed' as const
      })),
      cloudSpeechStatus: vi.fn(async () => ({ ok: false as const, code: 'CLOSED' as const })),
      onCloudSpeechEvent: vi.fn(
        (_captureId: string, _generation: number, callback: (event: CloudSpeechEvent) => void) => {
          const listener = (event: CloudSpeechEvent): void => {
            if (event.type === 'segment') {
              cloudSpeechLastSequences.set(
                cloudSpeechStreamKey(event.segment.stream),
                Math.max(cloudSpeechLastSequences.get(cloudSpeechStreamKey(event.segment.stream)) ?? 0, event.sequence)
              )
            }
            callback(event)
          }
          cloudSpeechListeners.add(listener)
          return () => {
            cloudSpeechListeners.delete(listener)
          }
        }
      ),
      getPermissions: vi.fn(() => getPermissionsImpl())
    },
    addEventListener: () => {},
    removeEventListener: () => {}
  })
  vi.stubGlobal('navigator', {
    platform: 'MacIntel',
    onLine: true,
    mediaDevices: {
      getUserMedia: () => getUserMediaImpl(),
      getDisplayMedia: () => getDisplayMediaImpl(),
      addEventListener: (type: string, listener: MediaDeviceListener) => {
        const listeners = mediaDeviceListeners.get(type) ?? new Set<MediaDeviceListener>()
        listeners.add(listener)
        mediaDeviceListeners.set(type, listeners)
      },
      removeEventListener: (type: string, listener: MediaDeviceListener) => {
        const listeners = mediaDeviceListeners.get(type)
        listeners?.delete(listener)
        if (listeners?.size === 0) mediaDeviceListeners.delete(type)
      }
    }
  })
  vi.stubGlobal('AudioContext', FakeAudioContext)
  vi.stubGlobal('AudioWorkletNode', FakeAudioWorkletNode)
  vi.stubGlobal('Worker', FakeWorker)
})

afterEach(async () => {
  host.unmount()
  await Promise.all([...startedTasks])
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('microphone device changes while paused', () => {
  it('keeps the warm mic when a device changes while paused, even if the next acquire would fail', async () => {
    const api = render('parakeet')
    await api.start('mic', 'fast', 'parakeet', 'English', 123)
    await settle()
    getUserMediaImpl = async () => {
      throw new DOMException('device missing', 'NotFoundError')
    }
    api.pause()
    await vi.advanceTimersByTimeAsync(200)
    expect(contexts[0]?.state).toBe('suspended')

    emitMediaDeviceEvent('devicechange')
    await vi.advanceTimersByTimeAsync(800)
    await settle()

    expect(window.toto.meetingMicAdmission).toHaveBeenCalledTimes(1)
    expect(streams).toHaveLength(1)
    expect(streams[0]?.track.stop).not.toHaveBeenCalled()
    expect(render('parakeet')).toMatchObject({ paused: true, capturing: true, listening: true, error: null })

    api.resume()
    await settle()
    expect(render('parakeet')).toMatchObject({ paused: false, capturing: true, listening: true })
    expect(streams).toHaveLength(1)
    expect(contexts[0]?.state).toBe('running')
    expect(window.toto.meetingMicAdmission).toHaveBeenCalledTimes(1)
  })

  it('recovers an ended mic track on resume and leaves it suspended until then', async () => {
    const api = render('parakeet')
    await api.start('mic', 'fast', 'parakeet', 'English', 123)
    await settle()
    api.pause()
    await vi.advanceTimersByTimeAsync(200)
    const track = streams[0]?.track
    if (!track) throw new Error('test microphone did not open')
    track.readyState = 'ended'
    track.onended?.()
    await settle()
    await vi.advanceTimersByTimeAsync(500)

    expect(window.toto.meetingMicAdmission).toHaveBeenCalledTimes(1)
    expect(track.stop).not.toHaveBeenCalled()
    expect(render('parakeet')).toMatchObject({ paused: true, capturing: true })

    api.resume()
    expect(render('parakeet').paused).toBe(false)
    await settle()
    await vi.waitFor(() => expect(window.toto.meetingMicAdmission).toHaveBeenCalledTimes(2))
    await settle()
    expect(render('parakeet')).toMatchObject({ paused: false, capturing: true, listening: true })
    expect(streams.filter((item) => item.kind === 'mic')).toHaveLength(2)
    expect(contexts[0]?.state).not.toBe('running')
  })

  it('retries resume recovery after the ended mic fails to reopen', async () => {
    const api = render('parakeet')
    await api.start('mic', 'fast', 'parakeet', 'English', 123)
    await settle()
    let attempts = 0
    getUserMediaImpl = async () => {
      attempts += 1
      // One reopen asks twice (preferred constraints, then `audio: true`); both must fail for the reopen to fail.
      if (attempts <= 2) throw new DOMException('device missing', 'NotFoundError')
      return makeStream('mic')
    }
    api.pause()
    await vi.advanceTimersByTimeAsync(200)
    const track = streams[0]?.track
    if (!track) throw new Error('test microphone did not open')
    track.readyState = 'ended'

    api.resume()
    await vi.advanceTimersByTimeAsync(0) // the old channel hands over its buffered audio before it closes
    await settle()
    expect(attempts).toBe(2)
    expect(streams.filter((item) => item.kind === 'mic')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(3_000)
    await settle()
    expect(attempts).toBe(3)
    expect(streams.filter((item) => item.kind === 'mic')).toHaveLength(2)
    expect(render('parakeet')).toMatchObject({ paused: false, capturing: true, listening: true })
  })

  it('recovers on resume when the paused mic track ended without an ended event', async () => {
    const api = render('parakeet')
    await api.start('mic', 'fast', 'parakeet', 'English', 123)
    await settle()
    api.pause()
    await vi.advanceTimersByTimeAsync(200)
    const track = streams[0]?.track
    if (!track) throw new Error('test microphone did not open')
    track.readyState = 'ended'

    api.resume()
    expect(render('parakeet').paused).toBe(false)
    // The old channel stays open until its buffered audio is handed over, so wait for the reopen itself.
    await vi.waitFor(() => expect(streams.filter((item) => item.kind === 'mic')).toHaveLength(2))
    await settle()
    expect(render('parakeet').capturing).toBe(true)
    expect(window.toto.meetingMicAdmission).toHaveBeenCalledTimes(2)
    expect(contexts[0]?.state).not.toBe('running')
  })

  it('resumes system audio while recovering only the ended microphone', async () => {
    const api = render('parakeet')
    await api.start('both', 'fast', 'parakeet', 'English', 123)
    await settle()
    expect(streams.map((item) => item.kind)).toEqual(['mic', 'system'])
    api.pause()
    await vi.advanceTimersByTimeAsync(200)
    const mic = streams[0]?.track
    if (!mic) throw new Error('test microphone did not open')
    mic.readyState = 'ended'

    api.resume()
    await settle()
    await vi.waitFor(() => expect(streams.filter((item) => item.kind === 'mic')).toHaveLength(2))
    expect(streams.filter((item) => item.kind === 'system')).toHaveLength(1)
    expect(contexts[1]?.state).toBe('running')
    expect(render('parakeet')).toMatchObject({ paused: false, capturing: true })
  })
})
