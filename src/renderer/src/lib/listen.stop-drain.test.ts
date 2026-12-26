/**
 * Task 2b1 — Stop owns the final worklet flush before it reports drained.
 *
 * The hook runs against the same small React/Web Audio boundary used by the
 * live-caption tests. External capture and native ASR are mocked; stop/queue,
 * transcript, error, and subscriber behavior are the real useListen code.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUNDLE_REPAIR } from '@shared/bundle-response'
import { CaptureSchema, type Track } from '@shared/contracts/speech'
import { detectLanguages } from '@shared/lang-id'
import {
  CLOUD_SPEECH_FULL_FRAME_BYTES,
  CLOUD_SPEECH_CAPTURE_CEILING_MAX_SAMPLES,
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
import {
  CLOUD_LANGUAGE_NEXT_START_MSG,
  ON_DEVICE_FALLBACK_NOTE,
  cloudSpeechStartMessage,
  cloudTrackLostMessage,
  cloudTrackReconnectingMessage,
  revokedCaptureMessage
} from './listen-notes'
import { confidenceForLanguageProbe } from './listen-language-probe'
import { onDeviceStartAcknowledgement } from './listen-on-device-switch'
import { liveSpeechRoute } from './speech-route-live'
import { speechRouteAfterSwitch } from '@shared/speech-route'
import { WHISPER_WORKLET_SRC } from './whisper-worklet-src'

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
let deferredCleanupReleases = new Set<() => void>()
let deferredSettlements = new Set<Promise<void>>()
let startedTasks = new Set<Promise<void>>()

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }

function deferred<T>(cleanupValue?: () => T): Deferred<T> {
  let resolve!: (value: T) => void
  let settled = false
  const promise = new Promise<T>((done) => {
    resolve = (value) => {
      settled = true
      done(value)
    }
  })
  const cleanupRelease = (): void => {
    if (!settled) resolve(cleanupValue ? cleanupValue() : (undefined as T))
  }
  const settledPromise = promise.then(
    () => undefined,
    () => undefined
  )
  deferredCleanupReleases.add(cleanupRelease)
  deferredSettlements.add(settledPromise)
  void settledPromise.then(() => {
    deferredCleanupReleases.delete(cleanupRelease)
    deferredSettlements.delete(settledPromise)
  })
  return { promise, resolve }
}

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

const brokerSpeech = { transport: 'broker-v1', engine: 'deepgram-nova3' } as const
const brokerConsent = {
  engine: 'deepgram-nova3',
  requestedTracks: ['microphone'] as Track[],
  disclosureVersion: 'cloud-speech-v1' as const
}
function renderBroker(): ListenApi {
  host.beginRender()
  const api = useListen(
    undefined,
    undefined,
    undefined,
    '',
    undefined,
    'cloud',
    'fast',
    undefined,
    undefined,
    undefined,
    brokerSpeech
  )
  return {
    ...api,
    start: (...args: Parameters<ListenApi['start']>) => trackStarted(api.start(...args))
  }
}

function renderWithMicDevice(deviceId: string, engine: Engine = 'parakeet'): ListenApi {
  host.beginRender()
  const api = useListen(undefined, undefined, undefined, deviceId, undefined, engine, 'fast')
  return {
    ...api,
    start: (...args: Parameters<ListenApi['start']>) => trackStarted(api.start(...args))
  }
}

function renderBeforeSettingsResolve(): ListenApi {
  host.beginRender()
  const api = useListen(undefined, undefined, undefined, '', undefined, undefined, 'fast')
  return {
    ...api,
    start: (...args: Parameters<ListenApi['start']>) => trackStarted(api.start(...args))
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

async function start(engine: Engine = 'parakeet', startedAt?: number): Promise<ListenApi> {
  const api = render(engine)
  await api.start('system', 'fast', engine, 'English', startedAt)
  await settle()
  if (engine === 'whisper') {
    workers.at(-1)?.emit({ type: 'ready', qualityDegraded: false })
    await settle()
  }
  return api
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
  deferredCleanupReleases = new Set()
  deferredSettlements = new Set()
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
  for (const release of [...deferredCleanupReleases]) release()
  await Promise.all([...startedTasks])
  await Promise.all([...deferredSettlements])
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('meeting admission handshake', () => {
  it.each([
    'mic',
    'system',
    'both'
  ] as const)('waits for accepted admission before opening %s audio', async (source) => {
    const admission = deferred<boolean>()
    vi.mocked(window.toto.setListeningState).mockImplementationOnce(() => admission.promise)

    const api = render()
    const starting = api.start(source, 'fast', 'parakeet', 'English', 123)
    await settle()

    expect(window.toto.setListeningState).toHaveBeenCalledWith(true, 123)
    expect(streams).toHaveLength(0)
    expect(worklets).toHaveLength(0)
    expect(window.toto.armAudio).not.toHaveBeenCalledWith(true)
    expect(window.toto.parakeetFeed).not.toHaveBeenCalled()
    expect(window.toto.appleSpeechFeed).not.toHaveBeenCalled()
    expect(window.toto.cloudSttStart).not.toHaveBeenCalled()
    expect(window.toto.cloudSpeechStart).not.toHaveBeenCalled()

    admission.resolve(true)
    await starting
    await settle()

    expect(streams).toHaveLength(source === 'both' ? 2 : 1)
    if (source !== 'both') expect(streams[0].kind).toBe(source)
    expect(worklets.length).toBeGreaterThan(0)
  })

  it.each([
    { source: 'mic', outcome: 'denied' },
    { source: 'mic', outcome: 'rejected' },
    { source: 'system', outcome: 'denied' },
    { source: 'system', outcome: 'rejected' },
    { source: 'both', outcome: 'denied' },
    { source: 'both', outcome: 'rejected' }
  ] as const)('fails closed for $source audio when admission is $outcome', async ({ source, outcome }) => {
    if (outcome === 'denied') {
      vi.mocked(window.toto.setListeningState).mockImplementationOnce(async () => false)
    } else {
      vi.mocked(window.toto.setListeningState).mockImplementationOnce(async () => {
        throw new Error('Synthetic admission IPC failure')
      })
    }

    const starting = render().start(source, 'fast', 'parakeet', 'English', 123)
    await starting
    await settle()

    const api = render()
    expect(api).toMatchObject({ listening: false, capturing: false })
    expect(api.error).toBe("Métis couldn't start listening. Try again.")
    expect(streams).toHaveLength(0)
    expect(worklets).toHaveLength(0)
    expect(window.toto.armAudio).not.toHaveBeenCalledWith(true)
    expect(window.toto.parakeetFeed).not.toHaveBeenCalled()
    expect(window.toto.cloudSttStart).not.toHaveBeenCalled()
    expect(window.toto.cloudSpeechStart).not.toHaveBeenCalled()
  })

  it.each([
    { source: 'mic', outcome: 'accepted' },
    { source: 'mic', outcome: 'denied' },
    { source: 'mic', outcome: 'rejected' },
    { source: 'system', outcome: 'accepted' },
    { source: 'system', outcome: 'denied' },
    { source: 'system', outcome: 'rejected' }
  ] as const)('retires pending $source admission without releasing a replacement after $outcome', async ({
    source,
    outcome
  }) => {
    const oldAdmission = deferred<boolean>()
    vi.mocked(window.toto.setListeningState).mockImplementationOnce(() =>
      oldAdmission.promise.then((accepted) => {
        if (outcome === 'rejected') throw new Error('Synthetic retired admission failure')
        return accepted
      })
    )

    const oldApi = render()
    const oldStarting = oldApi.start(source, 'fast', 'parakeet', 'English', 123)
    await settle()
    expect(streams).toHaveLength(0)
    expect(worklets).toHaveLength(0)

    oldApi.stop()
    await settle()
    expect(window.toto.setListeningState).toHaveBeenNthCalledWith(2, false, 123)

    const replacement = render()
    const replacementStarting = replacement.start('system', 'fast', 'parakeet', 'English', 456)
    await replacementStarting
    await settle()
    const replacementTrack = streams.find((stream) => stream.kind === 'system')?.track
    if (!replacementTrack) throw new Error('replacement system-audio stream did not open')

    oldAdmission.resolve(outcome === 'accepted')
    await oldStarting
    await settle()

    expect(window.toto.setListeningState.mock.calls).toEqual([
      [true, 123],
      [false, 123],
      [true, 456],
      [false, 123]
    ])
    expect(window.toto.setListeningState).not.toHaveBeenCalledWith(false, 456)
    expect(replacementTrack.stop).not.toHaveBeenCalled()
    expect(render().capturing).toBe(true)
    expect(render().error).toBeNull()

    replacement.stop()
    await vi.advanceTimersByTimeAsync(1)
    await settle()
  })

  it('keeps the replacement start guarded when a retired admission settles', async () => {
    const oldAdmission = deferred<boolean>()
    const replacementAdmission = deferred<boolean>()
    vi.mocked(window.toto.setListeningState).mockImplementation(async (active, startedAt) => {
      if (!active) return true
      return startedAt === 123 ? oldAdmission.promise : replacementAdmission.promise
    })
    const api = render()
    const oldStarting = api.start('system', 'fast', 'parakeet', 'English', 123)
    api.stop()
    await settle()
    const replacementStarting = render().start('system', 'fast', 'parakeet', 'English', 456)
    await settle()
    expect(window.toto.setListeningState).toHaveBeenCalledWith(true, 456)

    oldAdmission.resolve(false)
    await oldStarting
    await render().start('system', 'fast', 'parakeet', 'English', 789)
    expect(window.toto.setListeningState).not.toHaveBeenCalledWith(true, 789)
    expect(streams).toHaveLength(0)

    replacementAdmission.resolve(true)
    await replacementStarting
    expect(streams).toHaveLength(1)
    expect(render()).toMatchObject({ listening: true, capturing: true, error: null })
  })

  it('does not let device recovery open system audio during pending admission', async () => {
    const admission = deferred<boolean>()
    vi.mocked(window.toto.setListeningState).mockImplementationOnce(() => admission.promise)
    const starting = render().start('system', 'fast', 'parakeet', 'English', 123)
    emitMediaDeviceEvent('devicechange')
    await vi.advanceTimersByTimeAsync(800)
    expect(window.toto.armAudio).not.toHaveBeenCalledWith(true)
    expect(streams).toHaveLength(0)
    admission.resolve(true)
    await starting
    expect(streams).toHaveLength(1)
  })
})

describe('live audio transport identity', () => {
  it.each(['Stop', 'unmount'] as const)('releases an in-flight channel setup synchronously on %s', async (cleanup) => {
    const moduleLoad = deferred<void>()
    let moduleEntered = false
    addModuleImpl = () => {
      moduleEntered = true
      return moduleLoad.promise
    }
    const api = render('parakeet')
    const starting = api.start('mic', 'fast', 'parakeet', 'English', 123)
    try {
      await vi.waitFor(() => expect(moduleEntered).toBe(true))
      const pending = streams[0]?.track
      if (!pending) throw new Error('channel setup did not acquire its microphone before module load')

      if (cleanup === 'Stop') {
        api.stop()
      } else {
        host.unmount()
      }
      expect(pending.stop).toHaveBeenCalledOnce()
      expect(contexts[0]?.state).toBe('closed')

      moduleLoad.resolve()
      await starting
      expect(worklets).toHaveLength(0)
      expect(pending.stop).toHaveBeenCalledOnce()
      if (cleanup === 'Stop') expect(render('parakeet').capturing).toBe(false)
    } finally {
      if (cleanup === 'Stop') api.stop()
      else host.unmount()
      moduleLoad.resolve()
      await starting.catch(() => undefined)
    }
  })

  it('releases both the running and queued same-speaker acquisitions before module load settles', async () => {
    let releaseModule!: () => void
    let moduleLoads = 0
    let moduleEntered = false
    const moduleLoad = deferred<void>()
    addModuleImpl = () => {
      moduleLoads++
      moduleEntered = true
      releaseModule = () => moduleLoad.resolve()
      return moduleLoad.promise
    }
    getPermissionsImpl = async () => ({ screenRecording: 'granted' })
    const api = render('parakeet')
    const starting = api.start('system', 'fast', 'parakeet', 'English', 123)
    await vi.waitFor(() => expect(moduleEntered).toBe(true))
    expect(moduleLoads).toBe(1)
    expect(streams.map(({ kind }) => kind)).toEqual(['system'])

    render('parakeet')
    emitMediaDeviceEvent('devicechange')
    await vi.advanceTimersByTimeAsync(800)
    await settle()
    expect(streams.map(({ kind }) => kind)).toEqual(['system', 'system'])
    expect(moduleLoads).toBe(1)

    api.stop()
    await vi.advanceTimersByTimeAsync(2)
    await settle()
    expect(streams.every(({ track }) => track.stop.mock.calls.length >= 1)).toBe(true)
    expect(contexts[0]?.state).toBe('closed')
    await starting

    releaseModule()
    await settle()
    expect(worklets).toHaveLength(0)
    expect(streams.every(({ track }) => track.stop.mock.calls.length >= 1)).toBe(true)
  })

  it('releases the owned stream and context when AudioWorkletNode construction fails before publish', async () => {
    failWorkletConstructor = true
    const api = render('parakeet')
    await api.start('mic', 'fast', 'parakeet', 'English', 123)
    await settle()

    expect(streams[0]?.track.stop).toHaveBeenCalledOnce()
    expect(contexts[0]?.state).toBe('closed')
    expect(api.capturing).toBe(false)
  })

  it('clears published capture state and releases resources when worklet connect fails', async () => {
    failWorkletConnect = true
    const api = render('parakeet')
    await api.start('mic', 'fast', 'parakeet', 'English', 123)
    await settle()

    expect(streams[0]?.track.stop).toHaveBeenCalledOnce()
    expect(contexts[0]?.state).toBe('closed')
    expect(api.capturing).toBe(false)
  })

  it('marks both tracks captured only after both channels commit', async () => {
    const originalParse = CaptureSchema.safeParse.bind(CaptureSchema)
    const observedTracks: string[][] = []
    const parse = vi.spyOn(CaptureSchema, 'safeParse').mockImplementation((value) => {
      const result = originalParse(value)
      if (result.success) observedTracks.push(result.data.capturedTracks)
      return result
    })
    try {
      const api = render('parakeet')
      await api.start('both', 'fast', 'parakeet', 'English', 123)
      await settle()

      expect(streams.map(({ kind }) => kind)).toEqual(['mic', 'system'])
      expect(worklets).toHaveLength(2)
      expect(observedTracks).toContainEqual(['microphone', 'system'])
      expect(render('parakeet').capturing).toBe(true)
    } finally {
      parse.mockRestore()
    }
  })

  it.each(['mic', 'system'] as const)('keeps capture active when only the %s track is denied', async (denied) => {
    if (denied === 'mic') {
      getUserMediaImpl = async () => {
        throw new Error('microphone denied')
      }
    } else {
      getDisplayMediaImpl = async () => {
        throw new Error('system audio denied')
      }
    }
    const api = render('parakeet')
    await api.start('both', 'fast', 'parakeet', 'English', 123)
    await settle()

    expect(streams.map(({ kind }) => kind)).toEqual(denied === 'mic' ? ['system'] : ['mic'])
    expect(render('parakeet')).toMatchObject({
      capturing: true,
      captureDegraded: { side: denied === 'mic' ? 'you' : 'them' }
    })
  })

  it('clears capture status when both requested tracks are denied', async () => {
    getUserMediaImpl = async () => {
      throw new Error('microphone denied')
    }
    getDisplayMediaImpl = async () => {
      throw new Error('system audio denied')
    }
    const api = render('parakeet')
    await api.start('both', 'fast', 'parakeet', 'English', 123)
    await settle()

    expect(streams).toHaveLength(0)
    expect(render('parakeet')).toMatchObject({ listening: false, capturing: false })
  })

  it('keeps a current capture when an old ended callback fires after replacement', async () => {
    const originalApi = render('parakeet')
    await originalApi.start('mic', 'fast', 'parakeet', 'English', 123)
    await settle()
    const oldTrack = streams[0].track
    const oldEnded = oldTrack.onended
    expect(oldEnded).toBeTypeOf('function')

    render('parakeet').stop()
    await vi.advanceTimersByTimeAsync(1)
    await settle()
    const replacementApi = render('parakeet')
    await replacementApi.start('mic', 'fast', 'parakeet', 'English', 456)
    await settle()

    oldEnded?.()
    expect(render('parakeet').capturing).toBe(true)
    expect(streams.at(-1)?.track.readyState).toBe('live')
  })

  it('tears down the owned audio channel and its track subscription after the final flush ACK', async () => {
    const api = await start()
    const track = streams[0].track
    const context = contexts[0]
    const worklet = worklets[0]
    expect(track.onended).toBeTypeOf('function')

    api.stop()
    await vi.advanceTimersByTimeAsync(sealMode.delayMs)
    await settle()

    expect(track.stop).toHaveBeenCalledOnce()
    expect(track.onended).toBeNull()
    expect(worklet.port.onmessage).toBeNull()
    expect(context.state).toBe('closed')
  })

  it('rejects an unconfigured cloud selection without hiding an existing live capture', async () => {
    const api = render('parakeet')
    await api.start('mic', 'fast', 'parakeet', 'English', 123)
    await settle()
    const openedStreams = streams.length
    const openedContexts = contexts.length

    await api.start('mic', 'fast', 'cloud', 'English', 456)

    expect(streams).toHaveLength(openedStreams)
    expect(contexts).toHaveLength(openedContexts)
    expect(render('parakeet').capturing).toBe(true)
    expect(window.toto.cloudSttStart).not.toHaveBeenCalled()
  })

  it('force-stops the matching cloud session when current capture validation fails', async () => {
    const originalParse = CaptureSchema.safeParse.bind(CaptureSchema)
    const invalid = originalParse({})
    const parse = vi.spyOn(CaptureSchema, 'safeParse').mockImplementation((value) => {
      const capture = value as { capturedTracks?: unknown[] } | null
      if (capture && Array.isArray(capture.capturedTracks) && capture.capturedTracks.length > 0) {
        return invalid
      }
      return originalParse(value)
    })
    try {
      const api = render('cloud')
      await api.start('mic', 'fast', 'cloud', 'English', 123)
      await settle()

      expect(streams[0].track.stop).toHaveBeenCalled()
      expect(window.toto.cloudSttStop).toHaveBeenCalledWith({ force: true, captureId: 'listen:1' })
      expect(render('cloud').capturing).toBe(false)
    } finally {
      parse.mockRestore()
    }
  })

  it('records the provider acknowledged by main rather than the renderer selection', async () => {
    const originalParse = CaptureSchema.safeParse.bind(CaptureSchema)
    const parsedEngines: string[] = []
    const parse = vi.spyOn(CaptureSchema, 'safeParse').mockImplementation((value) => {
      const capture = value as { engine?: unknown } | null
      if (capture && typeof capture.engine === 'string') parsedEngines.push(capture.engine)
      return originalParse(value)
    })
    vi.mocked(window.toto.cloudSttStart).mockResolvedValue({
      ok: true,
      provider: 'cloudflare-nova3'
    } as Awaited<ReturnType<typeof window.toto.cloudSttStart>>)
    try {
      const api = render('cloud')
      await api.start('mic', 'fast', 'cloud', 'English', 123)
      await settle()

      expect(parsedEngines).toContain('cloudflare-nova3')
      expect(render('cloud').ready).toBe(true)
    } finally {
      parse.mockRestore()
    }
  })

  it('fails closed and force-stops cloud when start success omits its actual provider', async () => {
    vi.mocked(window.toto.cloudSttStart).mockResolvedValue({ ok: true })
    const api = render('cloud')
    await api.start('mic', 'fast', 'cloud', 'English', 123)
    await settle()

    expect(streams[0].track.stop).toHaveBeenCalled()
    expect(window.toto.cloudSttStop).toHaveBeenCalledWith({ force: true, captureId: 'listen:1' })
    expect(render('cloud')).toMatchObject({ listening: false, capturing: false, ready: false })
  })

  it('tracks committed microphone capture through recovery, pause, resume, and graceful Stop', async () => {
    let resolveRecovery!: (stream: MediaStream) => void
    let micAcquisitions = 0
    getUserMediaImpl = () => {
      micAcquisitions += 1
      return micAcquisitions === 1
        ? Promise.resolve(makeStream('mic'))
        : new Promise((resolve) => void (resolveRecovery = resolve))
    }
    let api = render('parakeet')
    await api.start('mic', 'fast', 'parakeet', 'English', 123)
    expect(render('parakeet').capturing).toBe(true)
    expect(streams).toHaveLength(1)

    const originalTrack = streams[0].track
    originalTrack.readyState = 'ended'
    originalTrack.onended?.()
    await vi.advanceTimersByTimeAsync(0) // the old channel hands over its buffered audio before it closes
    await settle()
    expect(render('parakeet').capturing).toBe(false)
    expect(micAcquisitions).toBe(2)

    resolveRecovery(makeStream('mic'))
    await settle()
    api = render('parakeet')
    expect(api.capturing).toBe(true)
    const openedStreamCount = streams.length

    api.pause()
    await settle()
    expect(render('parakeet')).toMatchObject({ capturing: true, paused: true })
    await vi.advanceTimersByTimeAsync(100)
    render('parakeet').resume()
    expect(render('parakeet')).toMatchObject({ capturing: true, paused: false })
    expect(streams).toHaveLength(openedStreamCount)

    render('parakeet').stop()
    await vi.advanceTimersByTimeAsync(1)
    expect(render('parakeet').capturing).toBe(false)
  })

  it('publishes the ready worker fallback and live language change as actual recognizer state', async () => {
    let api = render('whisper')
    await api.start('mic', 'fast', 'whisper', 'French', 123)
    await settle()
    const worker = workers.at(-1)
    if (!worker) throw new Error('test Whisper worker did not open')

    // This is the actual worker-ready path, not the pure status mapper: wasm is the packaged fallback.
    worker.emit({ type: 'ready', qualityDegraded: true, engine: 'wasm' })
    await settle()
    api = render('whisper')
    expect(api.recognizerStatus).toEqual({
      engine: 'whisper',
      model: 'whisper-base',
      languageMode: 'explicit',
      language: 'French',
      requestedLanguage: 'French'
    })

    await api.setLanguage('auto')
    await settle()
    api = render('whisper')
    expect(api.recognizerStatus).toMatchObject({
      model: 'whisper-base',
      languageMode: 'detecting',
      language: null,
      requestedLanguage: null
    })
  })

  it('raises the bounded live-mic no-speech cue and clears it on an admitted worklet window', async () => {
    let api = render()
    await api.start('mic', 'fast', 'parakeet', 'English', 123)
    await settle()

    await vi.advanceTimersByTimeAsync(30_000)
    api = render()
    expect(api.noSpeechWarning).toBe(true)

    worklets.at(-1)?.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    api = render()
    expect(api.noSpeechWarning).toBe(false)
  })

  it('reports unavailable, not fallback-default, when both selected and default microphone requests fail', async () => {
    let attempts = 0
    getUserMediaImpl = async () => {
      attempts++
      throw new Error('Synthetic selected and default microphone refusal')
    }

    let api = renderWithMicDevice('chosen-device')
    await api.start('mic', 'fast', 'parakeet', 'English', 123)
    await settle()
    api = renderWithMicDevice('chosen-device')

    expect(attempts).toBe(3)
    expect(api.captureHealth).toMatchObject({
      requestedDevice: true,
      selectionOutcome: 'unavailable',
      trackState: 'unavailable',
      inputSampleRate: null,
      inputChannelCount: null
    })
  })

  it('publishes unavailable after a live selected microphone ends and both recovery requests fail', async () => {
    let api = renderWithMicDevice('chosen-device')
    await api.start('mic', 'fast', 'parakeet', 'English', 123)
    await settle()
    const active = streams.find((entry) => entry.kind === 'mic')
    if (!active) throw new Error('expected an active microphone track')

    let attempts = 0
    getUserMediaImpl = async () => {
      attempts++
      throw new Error('Synthetic recovery microphone refusal')
    }
    active.track.readyState = 'ended'
    active.track.onended?.()
    await vi.waitFor(() => expect(attempts).toBe(3))
    await vi.waitFor(() => expect(renderWithMicDevice('chosen-device').captureHealth?.trackState).toBe('unavailable'))
    api = renderWithMicDevice('chosen-device')

    expect(attempts).toBe(3)
    expect(api.captureHealth).toMatchObject({
      requestedDevice: true,
      selectionOutcome: 'unavailable',
      trackState: 'unavailable'
    })
  })

  it('keeps the channel identity through track end so microphone recovery can reopen it', async () => {
    const api = render('parakeet')
    await api.start('mic', 'fast', 'parakeet', 'English', 123)
    await settle()
    const original = streams.find((entry) => entry.kind === 'mic')
    if (!original) throw new Error('expected an active microphone track')
    original.track.readyState = 'ended'
    original.track.onended?.()
    await vi.waitFor(() => expect(streams.filter((entry) => entry.kind === 'mic')).toHaveLength(2))
    await vi.waitFor(() => expect(render().captureHealth?.trackState).toBe('connected'))

    expect(streams.filter((entry) => entry.kind === 'mic')).toHaveLength(2)
    expect(original.track.stop).toHaveBeenCalledOnce()
    expect(render().captureHealth?.trackState).toBe('connected')
    expect(render().capturing).toBe(true)
    api.stop()
  })

  it('force-stops a delayed cloud start after both capture sources fail', async () => {
    let resolveCloudStart!: (result: { ok: true; provider: 'cloudflare-nova3' }) => void
    const offFinal = vi.fn()
    const offError = vi.fn()
    vi.mocked(window.toto.cloudSttStart).mockImplementation(
      () => new Promise((resolve) => void (resolveCloudStart = resolve))
    )
    vi.mocked(window.toto.onCloudSttFinal).mockReturnValue(offFinal)
    vi.mocked(window.toto.onCloudSttError).mockReturnValue(offError)
    getUserMediaImpl = async () => {
      throw new Error('Synthetic microphone refusal')
    }
    getDisplayMediaImpl = async () => {
      throw new Error('Synthetic system-audio refusal')
    }

    let api = render('cloud')
    await api.start('both', 'fast', 'cloud', 'English', 123)
    await settle()

    expect(window.toto.cloudSttStart).toHaveBeenCalledWith(expect.objectContaining({ captureId: 'listen:1' }))
    expect(window.toto.cloudSttStop).toHaveBeenNthCalledWith(1, {
      force: true,
      captureId: 'listen:1'
    })
    expect(vi.mocked(window.toto.onCloudSttFinal)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(window.toto.onCloudSttError)).toHaveBeenCalledTimes(1)
    expect(offFinal).toHaveBeenCalledTimes(1)
    expect(offError).toHaveBeenCalledTimes(1)

    // Capture already failed, then main accepts the delayed start. The ack must issue a second identity-scoped close.
    resolveCloudStart({ ok: true, provider: 'cloudflare-nova3' })
    await settle()
    api = render('cloud')

    expect(window.toto.cloudSttStop).toHaveBeenNthCalledWith(2, {
      force: true,
      captureId: 'listen:1'
    })
    expect(vi.mocked(window.toto.setListeningState).mock.calls).toEqual([
      [true, 123],
      [false, 123]
    ])
    expect(api.listening).toBe(false)
    expect(api.capturing).toBe(false)
  })

  it('closes opened capture channels when cloud speech fails after startup admission', async () => {
    let resolveCloudStart!: (result: { ok: false; error: string }) => void
    vi.mocked(window.toto.cloudSttStart).mockImplementation(
      () => new Promise((resolve) => void (resolveCloudStart = resolve))
    )

    let api = render('cloud')
    await api.start('both', 'fast', 'cloud', 'English', 123)
    await settle()

    const micTrack = streams.find((entry) => entry.kind === 'mic')?.track
    const systemTrack = streams.find((entry) => entry.kind === 'system')?.track
    if (!micTrack || !systemTrack) throw new Error('cloud startup did not open both capture channels')
    expect(micTrack.stop).not.toHaveBeenCalled()
    expect(systemTrack.stop).not.toHaveBeenCalled()

    resolveCloudStart({ ok: false, error: 'Synthetic cloud setup rejection' })
    await settle()
    api = render('cloud')

    expect(micTrack.stop).toHaveBeenCalledTimes(1)
    expect(systemTrack.stop).toHaveBeenCalledTimes(1)
    expect(window.toto.cloudSttStop).toHaveBeenCalledWith({
      force: true,
      captureId: 'listen:1'
    })
    expect(vi.mocked(window.toto.setListeningState).mock.calls).toEqual([
      [true, 123],
      [false, 123]
    ])
    expect(api.listening).toBe(false)
    expect(api.capturing).toBe(false)
  })

  it('closes opened capture channels when cloud speech startup rejects after admission', async () => {
    let rejectCloudStart!: (error: Error) => void
    vi.mocked(window.toto.cloudSttStart).mockImplementation(
      () => new Promise((_, reject) => void (rejectCloudStart = reject))
    )
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      let api = render('cloud')
      await api.start('both', 'fast', 'cloud', 'English', 123)
      await settle()

      const micTrack = streams.find((entry) => entry.kind === 'mic')?.track
      const systemTrack = streams.find((entry) => entry.kind === 'system')?.track
      if (!micTrack || !systemTrack) throw new Error('cloud startup did not open both capture channels')
      rejectCloudStart(new Error('Synthetic cloud startup exception'))
      await settle()
      api = render('cloud')

      expect(micTrack.stop).toHaveBeenCalledTimes(1)
      expect(systemTrack.stop).toHaveBeenCalledTimes(1)
      expect(window.toto.cloudSttStop).toHaveBeenCalledWith({
        force: true,
        captureId: 'listen:1'
      })
      expect(vi.mocked(window.toto.setListeningState).mock.calls).toEqual([
        [true, 123],
        [false, 123]
      ])
      expect(api.listening).toBe(false)
      expect(api.capturing).toBe(false)
    } finally {
      warning.mockRestore()
    }
  })

  it('releases admitted media when Parakeet setup is rejected after a cloud-only policy change', async () => {
    let resolveEnsure!: (value: Awaited<ReturnType<typeof window.toto.parakeetEnsure>>) => void
    vi.mocked(window.toto.parakeetStatus).mockResolvedValue({ ready: false, addonError: null })
    vi.mocked(window.toto.parakeetEnsure).mockImplementation(
      () => new Promise((resolve) => void (resolveEnsure = resolve))
    )
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await render('parakeet').start('both', 'fast', 'parakeet', 'English', 123)
      await settle()

      const micTrack = streams.find((entry) => entry.kind === 'mic')?.track
      const systemTrack = streams.find((entry) => entry.kind === 'system')?.track
      if (!micTrack || !systemTrack) throw new Error('Parakeet startup did not open both capture channels')

      renderWithEnterprise('parakeet', cloudOnlyProfile)
      resolveEnsure({ ok: false, error: 'Synthetic Parakeet setup rejection' })
      await settle()
      const api = renderWithEnterprise('parakeet', cloudOnlyProfile)

      expect(micTrack.stop).toHaveBeenCalledTimes(1)
      expect(systemTrack.stop).toHaveBeenCalledTimes(1)
      expect(vi.mocked(window.toto.setListeningState).mock.calls).toEqual([
        [true, 123],
        [false, 123]
      ])
      expect(api.listening).toBe(false)
      expect(api.capturing).toBe(false)
    } finally {
      warning.mockRestore()
    }
  })

  it('releases admitted media when repeated Parakeet failures cannot fall back under CLOUD_ONLY', async () => {
    vi.mocked(window.toto.parakeetFeed).mockRejectedValue(new Error('Synthetic Parakeet decode failure'))
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await render('parakeet').start('both', 'fast', 'parakeet', 'English', 123)
      await settle()

      const micTrack = streams.find((entry) => entry.kind === 'mic')?.track
      const systemTrack = streams.find((entry) => entry.kind === 'system')?.track
      const worklet = worklets.at(-1)
      if (!micTrack || !systemTrack || !worklet) throw new Error('Parakeet session did not open capture channels')

      renderWithEnterprise('parakeet', cloudOnlyProfile)
      for (let failure = 0; failure < 3; failure += 1) {
        worklet.emit({ audio: Float32Array.from([0.2]), partial: false })
        await settle()
      }
      const api = renderWithEnterprise('parakeet', cloudOnlyProfile)

      expect(micTrack.stop).toHaveBeenCalledTimes(1)
      expect(systemTrack.stop).toHaveBeenCalledTimes(1)
      expect(vi.mocked(window.toto.setListeningState).mock.calls).toEqual([
        [true, 123],
        [false, 123]
      ])
      expect(api.listening).toBe(false)
      expect(api.capturing).toBe(false)
    } finally {
      warning.mockRestore()
    }
  })

  it('does not bypass an already-started Stop drain when a late Parakeet failure reaches CLOUD_ONLY', async () => {
    let rejectFeed!: (reason?: unknown) => void
    vi.mocked(window.toto.parakeetFeed).mockImplementation(() => new Promise((_, reject) => void (rejectFeed = reject)))
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const api = await start('parakeet', 123)
      const track = streams.find((entry) => entry.kind === 'system')?.track
      const worklet = worklets.at(-1)
      if (!track || !worklet) throw new Error('Parakeet session did not open system capture')

      worklet.emit({ audio: Float32Array.from([0.2]), partial: false })
      await settle()
      sealMode.acknowledge = false
      api.stop()
      renderWithEnterprise('parakeet', cloudOnlyProfile)
      rejectFeed(new Error('Synthetic late Parakeet decode failure'))
      await settle()

      expect(track.stop).not.toHaveBeenCalled()
      expect(vi.mocked(window.toto.setListeningState).mock.calls).toEqual([[true, 123]])
      expect(renderWithEnterprise('parakeet', cloudOnlyProfile).listening).toBe(true)
    } finally {
      warning.mockRestore()
    }
  })

  it('uses the supplied meeting start for start and sealed Stop despite later clock changes', async () => {
    const api = await start('parakeet', 123)
    vi.setSystemTime(1_800_000_000_000)
    api.stop()
    await vi.advanceTimersByTimeAsync(1)
    expect(window.toto.setListeningState).toHaveBeenNthCalledWith(1, true, 123)
    expect(window.toto.setListeningState).toHaveBeenNthCalledWith(2, false, 123)
    expect(window.toto.setListeningState).toHaveBeenCalledTimes(2)
  })

  it('uses the admitted identity for a failed capture start', async () => {
    getUserMediaImpl = async () => {
      throw new Error('Synthetic microphone refusal')
    }
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await render().start('mic', 'fast', 'parakeet', 'English', 123)
      expect(window.toto.setListeningState).toHaveBeenNthCalledWith(1, true, 123)
      expect(window.toto.setListeningState).toHaveBeenNthCalledWith(2, false, 123)
      expect(render().listening).toBe(false)
    } finally {
      warning.mockRestore()
    }
  })

  it('notifies the exact current session once after a live Whisper worker crash', async () => {
    const api = await start('whisper', 123)
    workers.at(-1)!.crash('Synthetic live worker failure')
    api.stop()
    expect(window.toto.setListeningState).toHaveBeenNthCalledWith(1, true, 123)
    expect(window.toto.setListeningState).toHaveBeenNthCalledWith(2, false, 123)
    expect(window.toto.setListeningState).toHaveBeenCalledTimes(2)
  })

  it('a prewarm-only worker crash or unmount cannot send an unowned stop', async () => {
    render('whisper')
    await settle()
    workers.at(-1)!.crash('Synthetic idle worker failure')
    host.unmount()
    expect(window.toto.setListeningState).not.toHaveBeenCalled()
  })

  it.each([false, true])('unmount closes only its owned session (Stop pending=%s)', async (stopping) => {
    const api = await start('parakeet', 123)
    if (stopping) {
      sealMode.acknowledge = false
      api.stop()
    }
    host.unmount()
    await settle()
    expect(vi.mocked(window.toto.setListeningState).mock.calls).toEqual([
      [true, 123],
      [false, 123]
    ])
  })

  it('a superseded Stop cannot send A-off after B starts, but B Stop still carries B', async () => {
    const api = await start('parakeet', 123)
    sealMode.acknowledge = false
    api.stop()
    await start('parakeet', 456)
    await vi.advanceTimersByTimeAsync(4_001)
    expect(vi.mocked(window.toto.setListeningState).mock.calls).toEqual([
      [true, 123],
      [true, 456]
    ])
    sealMode.acknowledge = true
    render().stop()
    await vi.advanceTimersByTimeAsync(1)
    expect(window.toto.setListeningState).toHaveBeenLastCalledWith(false, 456)
  })

  it('cloud Stop waits for accepted PCM and keeps the final subscription through provider flush', async () => {
    let resolvePush!: () => void
    let resolveStop!: (value: { timedOut: boolean }) => void
    let onFinal: ((line: { id: string; speaker: 'you' | 'them'; text: string; name: string }) => void) | null = null
    vi.mocked(window.toto.cloudSttPush).mockImplementationOnce(
      () => new Promise<void>((resolve) => void (resolvePush = resolve))
    )
    vi.mocked(window.toto.cloudSttStop).mockImplementationOnce(
      () => new Promise<{ timedOut: boolean }>((resolve) => void (resolveStop = resolve))
    )
    vi.mocked(window.toto.onCloudSttFinal).mockImplementation((cb) => {
      onFinal = cb
      return () => void (onFinal = null)
    })

    const api = await start('cloud', 123)
    worklets.at(-1)!.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    expect(window.toto.cloudSttPush).toHaveBeenCalledOnce()
    expect(window.toto.cloudSttPush).toHaveBeenCalledWith(expect.any(Float32Array), 'them', 'listen:1')

    api.stop()
    await vi.advanceTimersByTimeAsync(1)
    expect(window.toto.cloudSttStop).not.toHaveBeenCalled()

    resolvePush()
    await settle()
    await vi.advanceTimersByTimeAsync(60)
    expect(window.toto.cloudSttStop).toHaveBeenCalledWith({ captureId: 'listen:1' })
    // Recap is gated on listening === false, so it stays ineligible while the provider owns the terminal response.
    expect(render('cloud').listening).toBe(true)
    expect(window.toto.setListeningState).toHaveBeenCalledTimes(1)

    onFinal?.({ id: 'final-cloud-1', speaker: 'them', text: 'Final cloud words.', name: 'Guest' })
    await settle()
    expect(render('cloud').text()).toBe('THEM (Guest): Final cloud words.')

    resolveStop({ timedOut: false })
    await settle()
    expect(render('cloud').listening).toBe(false)
    expect(window.toto.setListeningState).toHaveBeenLastCalledWith(false, 123)
  })

  it('a superseded cloud push cannot hold the next meeting Stop hostage', async () => {
    let resolveOldPush!: () => void
    vi.mocked(window.toto.cloudSttPush).mockImplementationOnce(
      () => new Promise<void>((resolve) => void (resolveOldPush = resolve))
    )

    const first = await start('cloud', 123)
    worklets.at(-1)!.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    first.stop()
    await vi.advanceTimersByTimeAsync(60)
    expect(window.toto.cloudSttStop).not.toHaveBeenCalled()

    const second = await start('cloud', 456)
    second.stop()
    await vi.advanceTimersByTimeAsync(60)
    expect(window.toto.cloudSttStop).toHaveBeenCalledWith({ captureId: 'listen:2' })

    resolveOldPush()
    await settle()
  })

  it('a local replacement force-closes an unfinished cloud finalization', async () => {
    let resolveCloudStop!: (value: { timedOut: boolean }) => void
    vi.mocked(window.toto.cloudSttStop).mockImplementationOnce(
      () => new Promise<{ timedOut: boolean }>((resolve) => void (resolveCloudStop = resolve))
    )

    const first = await start('cloud', 123)
    first.stop()
    await vi.advanceTimersByTimeAsync(60)
    expect(window.toto.cloudSttStop).toHaveBeenCalledOnce()

    await start('parakeet', 456)
    await settle()
    expect(window.toto.cloudSttStop).toHaveBeenLastCalledWith({ force: true, captureId: 'listen:1' })

    resolveCloudStop({ timedOut: false })
    await settle()
  })

  it('unmount force-closes a live cloud session and detaches its subscriptions', async () => {
    const offFinal = vi.fn()
    vi.mocked(window.toto.onCloudSttFinal).mockReturnValue(offFinal)
    await start('cloud', 123)
    host.unmount()
    await settle()
    expect(window.toto.cloudSttStop).toHaveBeenCalledWith({ force: true, captureId: 'listen:1' })
    expect(offFinal).toHaveBeenCalledOnce()
  })

  it('stops retained microphone tracks when a completed broker Pause is unmounted', async () => {
    const api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'English', 123, brokerConsent)
    api.pause()
    await vi.advanceTimersByTimeAsync(1)
    await settle()
    expect(streams[0]?.track.stop).not.toHaveBeenCalled()

    host.unmount()
    expect(streams[0]?.track.stop).toHaveBeenCalledOnce()
  })

  it.each(['parakeet', 'apple'] as const)('%s queues the window owner and keeps legacy ASR usable', async (engine) => {
    const feed = engine === 'parakeet' ? window.toto.parakeetFeed : window.toto.appleSpeechFeed
    vi.mocked(feed).mockResolvedValue({ text: 'Identity-bound speech.' })
    await start(engine, 123)
    worklets.at(-1)!.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    const expectedTail = engine === 'apple' ? [false, 'English'] : [false]
    expect(feed).toHaveBeenLastCalledWith(expect.any(Float32Array), 'them', 123, ...expectedTail)
    expect(render(engine).text()).toBe('THEM: Identity-bound speech.')
    await start(engine)
    worklets.at(-1)!.emit({ audio: Float32Array.from([0.3]), partial: false })
    await settle()
    expect(feed).toHaveBeenLastCalledWith(expect.any(Float32Array), 'them', undefined, ...expectedTail)
  })

  it('an old worklet callback cannot enqueue its audio under a newer owner', async () => {
    vi.mocked(window.toto.parakeetFeed).mockResolvedValue({ text: 'Only B speech.' })
    await start('parakeet', 123)
    const oldCallback = worklets.at(-1)!.port.onmessage!
    await start('parakeet', 456)
    oldCallback({ data: { audio: Float32Array.from([0.1]), partial: false } } as MessageEvent<WorkletMessage>)
    await settle()
    expect(window.toto.parakeetFeed).not.toHaveBeenCalled()
    worklets.at(-1)!.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    expect(window.toto.parakeetFeed).toHaveBeenCalledExactlyOnceWith(expect.any(Float32Array), 'them', 456, false)
    expect(render().text()).toBe('THEM: Only B speech.')
  })

  it('Whisper carries the queued identity on its operator tap and Parakeet language probe', async () => {
    const api = render('whisper')
    await api.start('mic', 'fast', 'whisper', 'auto', 123)
    await settle()
    workers.at(-1)!.emit({ type: 'ready', qualityDegraded: false })
    worklets.at(-1)!.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    expect(window.toto.parakeetFeed).toHaveBeenCalledExactlyOnceWith(expect.any(Float32Array), 'you', 123)
    expect(window.toto.speakerEmbed).toHaveBeenCalledExactlyOnceWith(expect.any(Float32Array), 'you', 123)
    workers.at(-1)!.emit({ type: 'text', text: 'Operator speech.', speaker: 'you' })
    await settle()
    expect(render('whisper').text()).toBe('YOU: Operator speech.')
  })

  it('Whisper retains the window identity across text delivery before requesting a THEM label', async () => {
    await start('whisper', 123)
    worklets.at(-1)!.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    vi.setSystemTime(1_800_000_000_000)
    workers.at(-1)!.emit({ type: 'text', text: 'Other participant speech.', speaker: 'them' })
    await settle()
    expect(window.toto.speakerEmbed).toHaveBeenCalledExactlyOnceWith(expect.any(Float32Array), 'them', 123)
    expect(render('whisper').text()).toBe('THEM: Other participant speech.')
  })

  it('Whisper in auto mode asks its worker to hold the opening window, and a confident probe sends a tentative pin', async () => {
    const probeText = 'a gente vai ver isso com você, não é, para o contrato agora'
    vi.mocked(window.toto.parakeetFeed).mockResolvedValue({
      text: probeText,
      name: undefined
    })
    const api = render('whisper')
    await api.start('mic', 'fast', 'whisper', 'auto', 123)
    await settle()
    const worker = workers.at(-1)!
    worker.emit({ type: 'ready', qualityDegraded: false })
    worklets.at(-1)!.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    expect(worker.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'audio', holdForPin: expect.any(Number) }),
      expect.any(Array)
    )
    const audioPost = worker.postMessage.mock.calls.find(([m]) => (m as { type?: string }).type === 'audio')
    expect((audioPost?.[0] as { holdForPin: number }).holdForPin).toBeGreaterThan(0)
    expect(worker.postMessage).toHaveBeenCalledWith({
      type: 'pinLanguage',
      language: 'Portuguese',
      tentative: true,
      confidence: confidenceForLanguageProbe(detectLanguages(probeText))
    })
  })

  it('an explicit language never holds a window', async () => {
    const api = render('whisper')
    await api.start('mic', 'fast', 'whisper', 'Portuguese', 123)
    await settle()
    const worker = workers.at(-1)!
    worker.emit({ type: 'ready', qualityDegraded: false })
    worklets.at(-1)!.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    const audioPost = worker.postMessage.mock.calls.find(([m]) => (m as { type?: string }).type === 'audio')
    expect((audioPost?.[0] as { holdForPin: number }).holdForPin).toBe(0)
  })
})

describe('live engine routing and vocabulary', () => {
  it('runs Parakeet for a pinned language it covers and routes a language it lacks to Whisper before any window', async () => {
    const covered = render('parakeet')
    await covered.start('system', 'fast', 'parakeet', 'Portuguese')
    await settle()
    expect(workers).toHaveLength(0)
    covered.stop()
    await vi.advanceTimersByTimeAsync(100)

    await render('parakeet').start('system', 'fast', 'parakeet', 'Japanese')
    await settle()
    expect(workers).toHaveLength(1)
    worklets.at(-1)!.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    expect(window.toto.parakeetFeed).not.toHaveBeenCalled()
  })

  it('repairs a near-miss product name in the committed line', async () => {
    vi.mocked(window.toto.parakeetFeed).mockResolvedValue({ text: 'We signed with Mantue today.', name: undefined })
    await start('parakeet')
    worklets.at(-1)!.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    await settle()
    expect(render().text()).toBe('THEM: We signed with Mantu today.')
  })
})

describe('ASR idle prewarm ownership', () => {
  it('does not guess an ASR warm before settings resolve or prewarm concrete Parakeet', async () => {
    renderBeforeSettingsResolve()
    await settle()
    expect(workers).toHaveLength(0)
    expect(window.toto.parakeetEnsure).not.toHaveBeenCalled()

    render('parakeet')
    host.rerunEffect(4)
    await settle()
    expect(workers).toHaveLength(0)
    expect(window.toto.parakeetEnsure).not.toHaveBeenCalled()
  })

  it('prewarms only a concrete Whisper choice at its requested quality and leaves Apple cold', async () => {
    render('whisper')
    await settle()
    expect(workers).toHaveLength(1)
    expect(workers[0].postMessage).toHaveBeenCalledWith({
      type: 'init',
      quality: 'fast',
      bundled: true
    })
    expect(window.toto.parakeetEnsure).not.toHaveBeenCalled()

    host.unmount()
    host.reset()
    workers = []
    render('apple')
    await settle()
    expect(workers).toHaveLength(0)
    expect(window.toto.parakeetEnsure).not.toHaveBeenCalled()
  })

  it('cancels an unresolved Whisper prewarm when the resolved choice changes to Parakeet', async () => {
    let resolveBundled!: (bundled: boolean) => void
    vi.mocked(window.toto.asrBundled).mockImplementation(
      () => new Promise((resolve) => void (resolveBundled = resolve))
    )
    render('whisper')
    await settle()
    expect(workers).toHaveLength(0)

    render('parakeet')
    host.rerunEffect(4)
    resolveBundled(true)
    await settle()

    expect(workers).toHaveLength(0)
    expect(window.toto.parakeetEnsure).not.toHaveBeenCalled()
  })

  it('cancels an unresolved Whisper prewarm when the hook unmounts', async () => {
    let resolveBundled!: (bundled: boolean) => void
    vi.mocked(window.toto.asrBundled).mockImplementation(
      () => new Promise((resolve) => void (resolveBundled = resolve))
    )
    render('whisper')
    await settle()
    host.unmount()
    resolveBundled(true)
    await settle()

    expect(workers).toHaveLength(0)
  })

  it('does not let a late prewarm re-init the worker already owned by live startup', async () => {
    const bundledResolvers: Array<(bundled: boolean) => void> = []
    vi.mocked(window.toto.asrBundled).mockImplementation(
      () => new Promise((resolve) => void bundledResolvers.push(resolve))
    )
    const api = render('whisper')
    await settle()
    expect(bundledResolvers).toHaveLength(1)

    await api.start('system', 'fast', 'whisper', 'English')
    await settle()
    expect(bundledResolvers).toHaveLength(2)
    bundledResolvers[1](true)
    await settle()
    expect(workers).toHaveLength(1)
    expect(workers[0].postMessage).toHaveBeenCalledTimes(1)
    expect(workers[0].postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'init',
        resetFollow: true,
        language: 'English'
      })
    )

    bundledResolvers[0](true)
    await settle()
    expect(workers).toHaveLength(1)
    expect(workers[0].postMessage).toHaveBeenCalledTimes(1)
  })

  it('captures and queues a cold Parakeet window while readiness is pending', async () => {
    let resolveStatus!: (status: { ready: boolean; addonError: null }) => void
    vi.mocked(window.toto.parakeetStatus).mockImplementation(
      () => new Promise((resolve) => void (resolveStatus = resolve))
    )
    vi.mocked(window.toto.parakeetFeed).mockResolvedValue({ text: 'Queued sentence.' })
    const api = render('parakeet')
    await settle()

    const started = api.start('system', 'fast', 'parakeet', 'English')
    await started // Capture completes independently of the held Parakeet readiness reply.
    const worklet = worklets.at(-1)
    expect(worklet).toBeDefined()
    worklet?.emit({ audio: new Float32Array([0.2]), partial: false })
    await settle()
    expect(window.toto.parakeetFeed).not.toHaveBeenCalled()

    resolveStatus({ ready: true, addonError: null })
    await started
    await settle()
    expect(window.toto.parakeetFeed).toHaveBeenCalledTimes(1)
    expect(window.toto.parakeetFeed).toHaveBeenCalledWith(expect.any(Float32Array), 'them', undefined, false)
  })
})

describe('worklet seal-and-flush protocol', () => {
  type RuntimeWorklet = {
    port: {
      onmessage: ((event: MessageEvent<unknown>) => void) | null
    }
    process(inputs: Float32Array[][]): boolean
  }

  function instantiate(messages: WorkletMessage[]): RuntimeWorklet {
    const registration: { ctor?: new () => RuntimeWorklet } = {}
    class FakeProcessor {
      port = {
        onmessage: null as ((event: MessageEvent<unknown>) => void) | null,
        postMessage: (message: WorkletMessage): void => void messages.push(message)
      }
    }
    new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', WHISPER_WORKLET_SRC)(
      FakeProcessor,
      (_name: string, cls: new () => RuntimeWorklet): void => void (registration.ctor = cls),
      16_000
    )
    if (!registration.ctor) throw new Error('worklet source registered no processor')
    return new registration.ctor()
  }

  function tone(samples: number, amplitude: number): Float32Array {
    const result = new Float32Array(samples)
    for (let i = 0; i < samples; i++) result[i] = amplitude * Math.sin((2 * Math.PI * 440 * i) / 16_000)
    return result
  }

  function modulatedTone(samples: number): Float32Array {
    const result = new Float32Array(samples)
    for (let i = 0; i < samples; i++) {
      const amplitude = Math.floor(i / 800) % 2 === 0 ? 0.1 : 0.01
      result[i] = amplitude * Math.sin((2 * Math.PI * 440 * i) / 16_000)
    }
    return result
  }

  it('posts the matching acknowledgement after the final buffered audio', () => {
    const messages: WorkletMessage[] = []
    const worklet = instantiate(messages)
    worklet.process([[tone(3_200, 0.1)]])

    worklet.port.onmessage?.({ data: { type: 'seal-and-flush', requestId: 'stop:7' } } as MessageEvent)

    expect(messages).toHaveLength(2)
    expect(messages[0]?.audio).toBeInstanceOf(Float32Array)
    expect(messages[0]?.partial).toBe(false)
    expect(messages[1]).toEqual({ type: 'flush-ack', requestId: 'stop:7' })
  })

  it('does not capture or emit any audio processed after it is sealed', () => {
    const messages: WorkletMessage[] = []
    const worklet = instantiate(messages)
    worklet.port.onmessage?.({ data: { type: 'seal-and-flush', requestId: 'stop:8' } } as MessageEvent)
    messages.length = 0

    worklet.process([[modulatedTone(20_800)]]) // crosses the 1.2s partial threshold when unsealed

    expect(messages).toHaveLength(0)
  })
})

describe('microphone recovery on devicechange', () => {
  it.each([
    ['a device is added while the current mic track is still live', 'live'],
    ['the connected mic was disconnected or replaced', 'ended']
  ] as const)('releases the existing meeting capture before replacement acquisition when %s', async (_scenario, state) => {
    const api = render('parakeet')
    await api.start('mic', 'fast', 'parakeet', 'English', 123)
    await settle()
    const original = streams[0]
    if (!original) throw new Error('test microphone did not open')
    const originalGrant = meetingGrants[0]
    if (!originalGrant) throw new Error('meeting admission did not create its first grant')
    original.track.readyState = state

    let replacementRequestedAfterRelease = false
    getUserMediaImpl = async () => {
      if (streams.length > 0) {
        replacementRequestedAfterRelease = original.track.stop.mock.calls.length === 1
      }
      return makeStream('mic')
    }

    emitMediaDeviceEvent('devicechange')
    await vi.advanceTimersByTimeAsync(800)
    await vi.waitFor(() => expect(window.toto.meetingMicAdmission).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(streams).toHaveLength(2))

    expect(replacementRequestedAfterRelease).toBe(true)
    expect(streams).toHaveLength(2)
    expect(window.toto.meetingMicAdmission).toHaveBeenCalledTimes(2)
    expect(window.toto.releaseMeetingMicCapture).toHaveBeenCalledExactlyOnceWith(originalGrant.captureId)
    expect(window.toto.releaseMeetingMicCapture.mock.invocationCallOrder[0]).toBeLessThan(
      window.toto.meetingMicAdmission.mock.invocationCallOrder[1]
    )
    expect(window.toto.setListeningState).toHaveBeenCalledTimes(1)
    expect(render('parakeet')).toMatchObject({ listening: true, capturing: true })
  })
})

describe('broker cloud speech Listen lifecycle', () => {
  it.each([
    'mic',
    'system'
  ] as const)('fails closed rather than replacing a broker %s channel on devicechange', async (side) => {
    const source = side === 'mic' ? 'mic' : 'system'
    const consent = side === 'mic' ? brokerConsent : { ...brokerConsent, requestedTracks: ['system'] as Track[] }
    const api = renderBroker()
    await api.start(source, 'fast', 'cloud', 'English', 789, consent)
    await settle()
    const initialStreams = streams.length
    const initialWorklets = worklets.length

    emitMediaDeviceEvent('devicechange')
    await vi.advanceTimersByTimeAsync(800)
    if (side === 'system') await vi.advanceTimersByTimeAsync(20_001)
    await settle()

    expect(streams).toHaveLength(initialStreams)
    expect(worklets).toHaveLength(initialWorklets)
    expect(window.toto.cloudSpeechCancel).toHaveBeenCalledOnce()
    expect(window.toto.cloudSttStart).not.toHaveBeenCalled()
    expect(renderBroker()).toMatchObject({ listening: false, capturing: false, ready: false })
    expect(streams.every(({ track }) => track.stop.mock.calls.length === 1)).toBe(true)
  })

  it('finishes Pause once and Stop releases its retained stream without a second Finish', async () => {
    const api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'English', 123, brokerConsent)
    await settle()
    expect(renderBroker().capturing).toBe(true)
    expect(window.toto.cloudSttStart).not.toHaveBeenCalled()

    api.pause()
    await vi.advanceTimersByTimeAsync(1)
    await settle()
    expect(renderBroker().paused).toBe(true)
    expect(window.toto.cloudSpeechFinish).toHaveBeenCalledTimes(1)
    expect(streams[0]?.track.stop).not.toHaveBeenCalled()

    renderBroker().stop()
    await settle()
    expect(window.toto.cloudSpeechFinish).toHaveBeenCalledTimes(1)
    expect(streams[0]?.track.stop).toHaveBeenCalledOnce()
    expect(window.toto.setListeningState.mock.calls).toEqual([
      [true, 123],
      [false, 123]
    ])
  })

  it('resumes a completed Pause with the retained tracks and a fresh capture generation', async () => {
    let api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'English', 456, brokerConsent)
    const startRequest = vi.mocked(window.toto.cloudSpeechStart).mock.calls[0]?.[0]
    const stream = cloudSpeechStreams.get('microphone')
    if (!startRequest || !stream) throw new Error('expected active broker stream')
    const finalEvent: CloudSpeechEvent = {
      type: 'segment',
      captureId: startRequest.captureId,
      captureGeneration: startRequest.capture.generation,
      sequence: 1,
      segment: {
        stream,
        engine: 'deepgram-nova3',
        index: 1,
        revision: 1,
        final: true,
        text: 'The final survives Pause.',
        startMs: 0,
        endMs: 700
      }
    }
    for (const listener of cloudSpeechListeners) listener(finalEvent)
    await settle()
    api.pause()
    await vi.advanceTimersByTimeAsync(1)
    await settle()

    api = renderBroker()
    api.resume()
    await settle()
    api = renderBroker()
    expect(api.capturing).toBe(true)
    expect(api.paused).toBe(false)
    expect(streams).toHaveLength(1)
    expect(contexts).toHaveLength(2)
    expect(window.toto.cloudSpeechStart).toHaveBeenCalledTimes(2)
    const starts = vi.mocked(window.toto.cloudSpeechStart).mock.calls.map(([request]) => request)
    expect(starts.map(({ capture }) => capture.generation)).toEqual([1, 2])
    expect(starts[1]?.capture).toMatchObject({ requestedTracks: ['microphone'], capturedTracks: ['microphone'] })
  })

  it('waits for the exact broker Pause drain before starting a resumed generation', async () => {
    let releaseFinish!: () => void
    const finish = vi.mocked(window.toto.cloudSpeechFinish).getMockImplementation()
    if (!finish) throw new Error('expected cloud finish mock')
    vi.mocked(window.toto.cloudSpeechFinish).mockImplementation(
      async (request) =>
        await new Promise<void>((resolve) => {
          releaseFinish = resolve
        }).then(() => finish(request))
    )
    let api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'English', 456, brokerConsent)
    const startRequest = vi.mocked(window.toto.cloudSpeechStart).mock.calls[0]?.[0]
    const stream = cloudSpeechStreams.get('microphone')
    if (!startRequest || !stream) throw new Error('expected active broker stream')
    const finalEvent: CloudSpeechEvent = {
      type: 'segment',
      captureId: startRequest.captureId,
      captureGeneration: startRequest.capture.generation,
      sequence: 1,
      segment: {
        stream,
        engine: 'deepgram-nova3',
        index: 1,
        revision: 1,
        final: true,
        text: 'The final survives Pause.',
        startMs: 0,
        endMs: 700
      }
    }
    api.pause()
    await vi.advanceTimersByTimeAsync(1)
    expect(window.toto.cloudSpeechFinish).toHaveBeenCalledOnce()
    for (const listener of cloudSpeechListeners) listener(finalEvent)
    await settle()

    api = renderBroker()
    api.resume()
    await settle()
    expect(window.toto.cloudSpeechStart).toHaveBeenCalledOnce()

    releaseFinish()
    await vi.waitFor(() => expect(window.toto.cloudSpeechStart).toHaveBeenCalledTimes(2))
    api = renderBroker()
    expect(window.toto.cloudSpeechStart).toHaveBeenCalledTimes(2)
    expect(api.capturing).toBe(true)
    expect(api.paused).toBe(false)
    expect(api.lines).toContainEqual(expect.objectContaining({ text: 'The final survives Pause.', speech: finalEvent }))
  })

  it('stores exact provider final text and event provenance for the correct track', async () => {
    let api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'French', 789, brokerConsent)
    await settle()
    const request = vi.mocked(window.toto.cloudSpeechStart).mock.calls[0]?.[0]
    const stream = cloudSpeechStreams.get('microphone')
    if (!request || !stream) throw new Error('mock broker start did not capture the microphone')
    const event: CloudSpeechEvent = {
      type: 'segment',
      captureId: request.captureId,
      captureGeneration: request.capture.generation,
      sequence: 1,
      segment: {
        stream,
        engine: 'deepgram-nova3',
        index: 1,
        revision: 1,
        final: true,
        text: 'Oui. Oui.',
        startMs: 0,
        endMs: 900
      },
      languages: ['fr-CA']
    }
    for (const listener of cloudSpeechListeners) listener(event)
    await settle()
    api = renderBroker()
    expect(api.lines).toContainEqual(expect.objectContaining({ text: 'Oui. Oui.', lang: 'fr-CA', speech: event }))
  })

  it('keeps Listen active through a ceiling drain, then tears down after the final result is applied', async () => {
    let releaseFinish!: () => void
    const finish = vi.mocked(window.toto.cloudSpeechFinish).getMockImplementation()
    if (!finish) throw new Error('expected cloud finish mock')
    vi.mocked(window.toto.cloudSpeechFinish).mockImplementation(
      async (request) => await new Promise<void>((resolve) => (releaseFinish = resolve)).then(() => finish(request))
    )
    let api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'English', 321, brokerConsent)
    await settle()
    const request = vi.mocked(window.toto.cloudSpeechStart).mock.calls[0]?.[0]
    const stream = cloudSpeechStreams.get('microphone')
    if (!request || !stream) throw new Error('expected active broker capture')

    const ceiling: CloudSpeechEvent = {
      type: 'capture-ceiling',
      captureId: request.captureId,
      captureGeneration: request.capture.generation,
      ceilingId: '00000000-0000-4000-8000-000000000901',
      maxSampleOffsetExclusive: CLOUD_SPEECH_CAPTURE_CEILING_MAX_SAMPLES
    }
    for (const listener of cloudSpeechListeners) listener(ceiling)
    await vi.waitFor(() => expect(window.toto.cloudSpeechFinish).toHaveBeenCalledOnce())
    expect(window.toto.cloudSpeechFinish).toHaveBeenCalledOnce()
    expect(renderBroker()).toMatchObject({ listening: true, capturing: true, ready: true })
    expect(streams[0]?.track.stop).not.toHaveBeenCalled()
    expect(window.toto.setListeningState.mock.calls).toEqual([[true, 321]])

    const finalEvent: CloudSpeechEvent = {
      type: 'segment',
      captureId: request.captureId,
      captureGeneration: request.capture.generation,
      sequence: 1,
      segment: {
        stream,
        engine: 'deepgram-nova3',
        index: 1,
        revision: 1,
        final: true,
        text: 'The final ceiling result is retained.',
        startMs: 0,
        endMs: 700
      }
    }
    for (const listener of cloudSpeechListeners) listener(finalEvent)
    await settle()
    api = renderBroker()
    expect(api.lines).toContainEqual(expect.objectContaining({ text: finalEvent.segment.text, speech: finalEvent }))
    expect(streams[0]?.track.stop).not.toHaveBeenCalled()

    releaseFinish()
    await vi.waitFor(() => expect(renderBroker()).toMatchObject({ listening: false, capturing: false, ready: false }))
    api = renderBroker()
    expect(api).toMatchObject({ listening: false, capturing: false, ready: false })
    expect(api.error).toContain('four-hour capture limit')
    expect(streams[0]?.track.stop).toHaveBeenCalledOnce()
    expect(window.toto.setListeningState.mock.calls).toEqual([
      [true, 321],
      [false, 321]
    ])
  })

  it('reports an incomplete ceiling tail honestly while releasing the current Listen capture', async () => {
    vi.mocked(window.toto.cloudSpeechFinish).mockImplementation(async (request) => ({
      ok: true,
      captureId: request.captureId,
      captureGeneration: request.captureGeneration,
      complete: false,
      reason: 'incomplete',
      tracks: request.tracks.map(({ track }) => ({
        stream: cloudSpeechStreams.get(track)!,
        lastSequence: 0,
        closeConfirmed: false,
        tail: 'incomplete',
        reason: 'unknown' as const
      }))
    }))
    let api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'English', 654, brokerConsent)
    await settle()
    const request = vi.mocked(window.toto.cloudSpeechStart).mock.calls[0]?.[0]
    if (!request) throw new Error('expected active broker capture')
    const ceiling: CloudSpeechEvent = {
      type: 'capture-ceiling',
      captureId: request.captureId,
      captureGeneration: request.capture.generation,
      ceilingId: '00000000-0000-4000-8000-000000000902',
      maxSampleOffsetExclusive: CLOUD_SPEECH_CAPTURE_CEILING_MAX_SAMPLES
    }
    for (const listener of cloudSpeechListeners) listener(ceiling)
    await vi.waitFor(() => expect(renderBroker()).toMatchObject({ listening: false, capturing: false, ready: false }))

    api = renderBroker()
    expect(api).toMatchObject({ listening: false, capturing: false, ready: false })
    expect(api.error).toContain('final transcript could not be confirmed')
    expect(streams[0]?.track.stop).toHaveBeenCalledOnce()
    expect(window.toto.setListeningState.mock.calls).toEqual([
      [true, 654],
      [false, 654]
    ])
  })

  it('lets an active Pause drain the ceiling result before final capture teardown', async () => {
    sealMode = { delayMs: 80, acknowledge: true, throwOnPost: false }
    let api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'English', 987, brokerConsent)
    await settle()
    const request = vi.mocked(window.toto.cloudSpeechStart).mock.calls[0]?.[0]
    if (!request) throw new Error('expected active broker capture')
    const track = streams[0]?.track
    if (!track) throw new Error('expected active microphone track')

    api.pause()
    await settle()
    expect(window.toto.cloudSpeechFinish).not.toHaveBeenCalled()
    const ceiling: CloudSpeechEvent = {
      type: 'capture-ceiling',
      captureId: request.captureId,
      captureGeneration: request.capture.generation,
      ceilingId: '00000000-0000-4000-8000-000000000903',
      maxSampleOffsetExclusive: CLOUD_SPEECH_CAPTURE_CEILING_MAX_SAMPLES
    }
    for (const listener of cloudSpeechListeners) listener(ceiling)

    await vi.advanceTimersByTimeAsync(80)
    await settle()
    api = renderBroker()
    expect(window.toto.cloudSpeechFinish).toHaveBeenCalledOnce()
    expect(api).toMatchObject({ listening: false, capturing: false, paused: false, ready: false })
    expect(api.error).toContain('four-hour capture limit')
    expect(track.stop).toHaveBeenCalledOnce()
    expect(window.toto.setListeningState.mock.calls).toEqual([
      [true, 987],
      [false, 987]
    ])
  })

  it('fails closed and cancels broker speech when an acquired track ends', async () => {
    const api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'English', 789, brokerConsent)
    const track = streams[0]?.track
    if (!track) throw new Error('expected broker microphone track')

    track.readyState = 'ended'
    track.onended?.()
    await settle()

    expect(window.toto.cloudSpeechCancel).toHaveBeenCalledOnce()
    expect(window.toto.cloudSpeechFinish).not.toHaveBeenCalled()
    expect(track.stop).toHaveBeenCalledOnce()
    expect(renderBroker().capturing).toBe(false)
    expect(window.toto.cloudSpeechStart).toHaveBeenCalledOnce()
  })

  it('releases the current broker capture after a live frame transport failure', async () => {
    const api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'English', 789, brokerConsent)
    const worklet = worklets[0]
    const track = streams[0]?.track
    if (!worklet || !track) throw new Error('expected an active broker microphone channel')
    vi.mocked(window.toto.cloudSpeechFrame).mockRejectedValue(new Error('synthetic frame transport failure'))

    worklet.emit({
      type: 'pcm-frame',
      sequence: 1,
      sampleOffset: 0,
      sampleRate: 16_000,
      audio: new Float32Array(1_600)
    })
    await settle()

    expect(window.toto.cloudSpeechFrame).toHaveBeenCalledOnce()
    expect(window.toto.cloudSpeechCancel).toHaveBeenCalledOnce()
    expect(window.toto.cloudSpeechFinish).not.toHaveBeenCalled()
    expect(window.toto.cloudSttStart).not.toHaveBeenCalled()
    expect(track.stop).toHaveBeenCalledOnce()
    expect(contexts[0]?.state).toBe('closed')
    expect(renderBroker()).toMatchObject({ listening: false, capturing: false, ready: false })
  })

  it('ignores an old broker frame failure after a replacement capture owns the hook', async () => {
    let rejectOldFrame!: (error: Error) => void
    vi.mocked(window.toto.cloudSpeechFrame).mockImplementation(
      () => new Promise((_resolve, reject) => void (rejectOldFrame = reject))
    )
    let api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'English', 789, brokerConsent)
    const oldWorklet = worklets[0]
    if (!oldWorklet) throw new Error('expected the first broker microphone channel')
    oldWorklet.emit({
      type: 'pcm-frame',
      sequence: 1,
      sampleOffset: 0,
      sampleRate: 16_000,
      audio: new Float32Array(1_600)
    })
    await settle()
    expect(window.toto.cloudSpeechFrame).toHaveBeenCalledOnce()

    api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'English', 790, brokerConsent)
    const replacementTrack = streams.at(-1)?.track
    if (!replacementTrack) throw new Error('expected replacement broker stream')
    rejectOldFrame(new Error('stale frame transport failure'))
    await settle()

    expect(window.toto.cloudSpeechStart).toHaveBeenCalledTimes(2)
    expect(replacementTrack.stop).not.toHaveBeenCalled()
    expect(renderBroker()).toMatchObject({ listening: true, capturing: true, ready: true })
  })
})

describe('useListen Stop flush ownership', () => {
  it('stops a late meeting stream when the overlay hides before getUserMedia resolves', async () => {
    let resolveMic!: (stream: MediaStream) => void
    let getUserMediaStarted = false
    getUserMediaImpl = () => {
      getUserMediaStarted = true
      return new Promise((resolve) => {
        resolveMic = resolve
      })
    }
    const api = render('parakeet')
    const starting = api.start('mic', 'fast', 'parakeet', 'English', 701)
    await settle()
    const grant = meetingGrants.at(-1)
    const revokeListener = vi.mocked(window.toto.onMeetingMicCaptureRevoked).mock.calls.at(-1)?.[0]
    if (!grant || !revokeListener || !getUserMediaStarted || !resolveMic) {
      throw new Error('meeting microphone did not reach its pending getUserMedia request')
    }

    await window.toto.hide()
    const lateStream = makeStream('mic')
    const lateTrack = streams.at(-1)?.track
    if (!lateTrack) throw new Error('late stream test track was not created')
    resolveMic(lateStream)
    await starting
    await settle()

    expect(window.toto.confirmMeetingMicCapture).not.toHaveBeenCalled()
    expect(lateTrack.stop).toHaveBeenCalledOnce()
    expect(worklets).toHaveLength(0)
    expect(render('parakeet').capturing).toBe(false)
  })

  it('stops a meeting stream when main denies post-getUserMedia confirmation', async () => {
    vi.mocked(window.toto.confirmMeetingMicCapture).mockResolvedValue(false)
    const api = render('parakeet')
    await api.start('mic', 'fast', 'parakeet', 'English', 703)
    await settle()
    const micTracks = streams.filter((entry) => entry.kind === 'mic').map((entry) => entry.track)
    if (micTracks.length === 0) throw new Error('meeting microphone stream did not resolve')

    expect(window.toto.confirmMeetingMicCapture).toHaveBeenCalledTimes(micTracks.length)
    for (const track of micTracks) expect(track.stop).toHaveBeenCalledOnce()
    expect(worklets).toHaveLength(0)
    expect(render('parakeet').capturing).toBe(false)
  })

  it('keeps an established meeting stream alive when the overlay hides', async () => {
    const api = render('parakeet')
    await api.start('mic', 'fast', 'parakeet', 'English', 702)
    await settle()
    const grant = meetingGrants.at(-1)
    const activeTrack = streams.find((entry) => entry.kind === 'mic')?.track
    if (!grant || !activeTrack) throw new Error('meeting microphone did not establish a stream')

    expect(window.toto.confirmMeetingMicCapture).toHaveBeenCalledWith(grant.captureId, grant.startedAt)
    expect(grant.established).toBe(true)
    await window.toto.hide()

    expect(activeTrack.stop).not.toHaveBeenCalled()
    expect(render('parakeet').capturing).toBe(true)
  })

  it('settles a local-ASR Stop observer as revoked when a hard lifecycle revoke interrupts drain', async () => {
    let resolveFeed!: (value: { text: string; name?: string }) => void
    vi.mocked(window.toto.parakeetFeed).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFeed = resolve
        })
    )
    const api = render('parakeet')
    const revokeListener = vi.mocked(window.toto.onMeetingMicCaptureRevoked).mock.calls.at(-1)?.[0]
    if (!revokeListener) throw new Error('test Listen hook did not register its meeting revocation listener')
    await api.start('mic', 'fast', 'parakeet', 'English', 654)
    await settle()
    const grant = meetingGrants.at(-1)
    const worklet = worklets.at(-1)
    if (!grant || !worklet) throw new Error('test microphone capture did not open')

    worklet.emit({ audio: new Float32Array([0.2]), partial: false })
    await settle()
    expect(window.toto.parakeetFeed).toHaveBeenCalledOnce()
    const stopObserver = vi.fn()
    api.stop(stopObserver)
    await vi.advanceTimersByTimeAsync(1)
    await settle()
    expect(stopObserver).not.toHaveBeenCalled()

    revokeListener({ ...grant, reason: 'sign-out' })
    await settle()
    expect(stopObserver).toHaveBeenCalledOnce()
    expect(stopObserver).toHaveBeenCalledWith('revoked')
    expect(window.toto.cloudSpeechCancel).not.toHaveBeenCalled()
    expect(render('parakeet').capturing).toBe(false)

    // Keep the deliberately unresolved decoder from leaking into teardown if a future assertion changes.
    resolveFeed({ text: 'Late local result.', name: 'Alice' })
    await settle()
  })

  it('a screen-locked revoke publishes endedBy and the lock copy', async () => {
    const api = render('parakeet')
    const revokeListener = vi.mocked(window.toto.onMeetingMicCaptureRevoked).mock.calls.at(-1)?.[0]
    if (!revokeListener) throw new Error('test Listen hook did not register its meeting revocation listener')
    await api.start('mic', 'fast', 'parakeet', 'English', 777)
    await settle()
    const grant = meetingGrants.at(-1)
    if (!grant) throw new Error('test microphone capture did not open')
    expect(render('parakeet').endedBy).toBeNull()

    revokeListener({ ...grant, reason: 'screen-locked' })
    // Fail-closed: the forced revoke tears capture down synchronously, with no drain.
    await settle()

    const ended = render('parakeet')
    expect(ended.endedBy).toEqual({ reason: 'screen-locked', startedAt: 777 })
    expect(ended.error).toBe(revokedCaptureMessage('screen-locked', platform.isWindows))
    expect(ended.error).toMatch(/locked/)
    expect(ended).toMatchObject({ listening: false, capturing: false })

    // A fresh start clears the marker so an old lock never saves or banners a new meeting.
    await ended.start('mic', 'fast', 'parakeet', 'English', 778)
    await settle()
    expect(render('parakeet').endedBy).toBeNull()
  })

  it('a user-stop notice never publishes endedBy', async () => {
    const api = render('parakeet')
    const revokeListener = vi.mocked(window.toto.onMeetingMicCaptureRevoked).mock.calls.at(-1)?.[0]
    if (!revokeListener) throw new Error('test Listen hook did not register its meeting revocation listener')
    await api.start('mic', 'fast', 'parakeet', 'English', 779)
    await settle()
    const grant = meetingGrants.at(-1)
    if (!grant) throw new Error('test microphone capture did not open')
    revokeListener({ ...grant, reason: 'user-stop' })
    await settle()
    expect(render('parakeet').endedBy).toBeNull()
    expect(render('parakeet').capturing).toBe(true)
  })

  it('applies a mid-meeting language change to a live cloud session and says when it lands', async () => {
    let api = render('cloud')
    await api.start('mic', 'fast', 'cloud', 'English', 123)
    await settle()
    api = render('cloud')
    expect(api).toMatchObject({ capturing: true, ready: true })
    const before = api.recognizerStatus

    await api.setLanguage('French')
    await settle()

    expect(window.toto.cloudSttUpdateLang).toHaveBeenCalledWith('French', null, 'listen:1')
    api = render('cloud')
    expect(api.error).toBe(CLOUD_LANGUAGE_NEXT_START_MSG)
    expect(api.recognizerStatus).toEqual(before)
  })

  it('marks a dropped cloud track per side, then clears only its own note when main reconnects it', async () => {
    let api = render('cloud')
    await api.start('mic', 'fast', 'cloud', 'English', 123)
    await settle()
    const onError = vi.mocked(window.toto.onCloudSttError).mock.calls.at(-1)?.[0]
    const onRecovered = vi.mocked(window.toto.onCloudSttTrackRecovered).mock.calls.at(-1)?.[0]
    if (!onError || !onRecovered) throw new Error('test Listen hook did not subscribe to cloud track events')

    onError('Cloud STT provider connection closed unexpectedly (them).', { channel: 'them', recovering: true })
    api = render('cloud')
    expect(api.captureDegraded).toEqual({
      side: 'them',
      note: cloudTrackReconnectingMessage('them'),
      permission: false
    })
    expect(api.error).toBe(cloudTrackReconnectingMessage('them'))
    expect(api.listening).toBe(true)

    onRecovered('them')
    api = render('cloud')
    expect(api.captureDegraded).toBeNull()
    expect(api.error).toBeNull()

    onError('gave up', { channel: 'you', recovering: false })
    expect(render('cloud').error).toBe(cloudTrackLostMessage('you'))
  })

  it('shows fixed copy, not raw transport text, when the cloud connection cannot start', async () => {
    vi.mocked(window.toto.cloudSttStart).mockResolvedValue({
      ok: false,
      code: 'CONNECT',
      error: 'Cloud STT nova WebSocket error: getaddrinfo ENOTFOUND gateway.example'
    })
    const api = render('cloud')
    await api.start('mic', 'fast', 'cloud', 'English', 123)
    await settle()
    expect(render('cloud').error).toBe(cloudSpeechStartMessage('CONNECT'))
    expect(render('cloud').error).not.toMatch(/getaddrinfo|WebSocket/)
  })

  it('classifies a busy microphone instead of blaming permissions', async () => {
    getUserMediaImpl = async () => {
      throw Object.assign(new Error('Could not start audio source'), { name: 'NotReadableError' })
    }
    const api = render('parakeet')
    await api.start('mic', 'fast', 'parakeet', 'English', 123)
    await settle()
    expect(render('parakeet').error).toMatch(/another app is using it/)
  })

  it('keeps a completed graceful Stop after its delayed user-stop grant notice', async () => {
    const api = renderBroker()
    const revokeListener = vi.mocked(window.toto.onMeetingMicCaptureRevoked).mock.calls.at(-1)?.[0]
    if (!revokeListener) throw new Error('test Listen hook did not register its meeting revocation listener')
    await api.start('mic', 'fast', 'cloud', 'English', 321, brokerConsent)
    await settle()
    const grant = meetingGrants.at(-1)
    if (!grant) throw new Error('test meeting microphone grant was not created')
    const drained = vi.fn()

    api.stop(drained)
    await vi.advanceTimersByTimeAsync(1)
    await settle()
    expect(drained).toHaveBeenCalledOnce()
    expect(window.toto.releaseMeetingMicCapture).toHaveBeenCalledWith(grant.captureId)

    revokeListener({ ...grant, reason: 'user-stop' })
    await settle()

    expect(drained).toHaveBeenCalledOnce()
    expect(window.toto.cloudSpeechCancel).not.toHaveBeenCalled()
    expect(window.toto.cloudSpeechFinish).toHaveBeenCalledOnce()
    expect(window.toto.cloudSttStop).not.toHaveBeenCalledWith({ force: true, captureId: expect.any(String) })
    expect(renderBroker().capturing).toBe(false)
  })

  it('waits for a delayed paused-session flush ACK and commits its preceding final audio', async () => {
    sealMode = { delayMs: 200, audio: new Float32Array([0.2]), acknowledge: true, throwOnPost: false }
    vi.mocked(window.toto.parakeetFeed).mockResolvedValue({ text: 'The final paused sentence.', name: 'Alice' })
    let api = await start()
    api.pause()
    await vi.advanceTimersByTimeAsync(80)
    api = render()
    expect(api.paused).toBe(true)

    const drained = vi.fn()
    api.stop(drained)
    await vi.advanceTimersByTimeAsync(199)
    expect(drained).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(61)
    await settle()
    api = render()
    expect(drained).toHaveBeenCalledTimes(1)
    expect(api.text()).toBe('THEM (Alice): The final paused sentence.')
  })

  it('keeps every repeated Stop subscriber pending until the shared active decode drains', async () => {
    let resolveFeed!: (value: { text: string; name?: string }) => void
    vi.mocked(window.toto.parakeetFeed).mockImplementation(() => new Promise((resolve) => void (resolveFeed = resolve)))
    const api = await start()
    const worklet = worklets.at(-1)
    if (!worklet) throw new Error('test worklet did not open')
    worklet.emit({ audio: new Float32Array([0.2]), partial: false })
    await settle()

    const first = vi.fn()
    const second = vi.fn()
    api.stop(first)
    api.stop(second)
    await vi.advanceTimersByTimeAsync(100)
    expect(first).not.toHaveBeenCalled()
    expect(second).not.toHaveBeenCalled()

    resolveFeed({ text: 'The pending sentence.', name: 'Alice' })
    await settle()
    await vi.advanceTimersByTimeAsync(60)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('keeps draining a healthy serial native backlog while sealed outstanding work makes progress', async () => {
    let call = 0
    vi.mocked(window.toto.parakeetFeed).mockImplementation(
      () =>
        new Promise((resolve) => {
          const text = call++ === 0 ? 'First healthy window.' : 'Second healthy window.'
          setTimeout(() => resolve({ text, name: 'Alice' }), 4_000)
        })
    )
    let api = await start()
    const worklet = worklets.at(-1)
    if (!worklet) throw new Error('test worklet did not open')
    worklet.emit({ audio: new Float32Array([0.2]), partial: false })
    worklet.emit({ audio: new Float32Array([0.3]), partial: false })
    await settle()

    const drained = vi.fn()
    api.stop(drained)
    await vi.advanceTimersByTimeAsync(7_000)
    await settle()
    expect(drained).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1_200)
    await settle()
    api = render()
    expect(drained).toHaveBeenCalledTimes(1)
    expect(api.text()).toBe('THEM (Alice): First healthy window.\nTHEM (Alice): Second healthy window.')
  })

  it('finishes a sealed native backlog whose windows all fail: each window is retried, lost alone, and Whisper never starts', async () => {
    vi.mocked(window.toto.parakeetFeed).mockImplementation(
      () => new Promise((_, reject) => setTimeout(() => reject(new Error('native decode rejected')), 1_000))
    )
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const api = await start()
      const worklet = worklets.at(-1)
      if (!worklet) throw new Error('test worklet did not open')
      for (let i = 0; i < 4; i++) worklet.emit({ audio: new Float32Array([0.2 + i / 10]), partial: false })
      await settle()

      const drained = vi.fn()
      api.stop(drained)
      await vi.advanceTimersByTimeAsync(20_000)
      await settle()

      expect(drained).toHaveBeenCalledTimes(1)
      expect(vi.mocked(window.toto.parakeetFeed)).toHaveBeenCalledTimes(8)
      expect(window.toto.asrBundled).not.toHaveBeenCalled()
      expect(workers).toHaveLength(0)
    } finally {
      warning.mockRestore()
    }
  })

  it('uses the explicit Stop-only Whisper no-progress bound while a worker is not ready', async () => {
    let api = render('whisper')
    await api.start('system', 'fast', 'whisper', 'English')
    await settle()
    const worklet = worklets.at(-1)
    const worker = workers.at(-1)
    if (!worklet || !worker) throw new Error('test Whisper capture did not open')
    worklet.emit({ audio: new Float32Array([0.2]), partial: false })

    const drained = vi.fn()
    api.stop(drained)
    await vi.advanceTimersByTimeAsync(179_999)
    expect(drained).not.toHaveBeenCalled()
    expect(worker.terminate).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(100)
    await settle()
    api = render('whisper')
    expect(drained).toHaveBeenCalledTimes(1)
    expect(worker.terminate).toHaveBeenCalledTimes(1)
    expect(api.error).toContain('transcript may be incomplete')
  })

  it('terminates a hung Whisper worker at the no-progress bound and ignores its late messages', async () => {
    let api = await start('whisper')
    const worklet = worklets.at(-1)
    const staleWorker = workers.at(-1)
    if (!worklet || !staleWorker) throw new Error('test Whisper capture did not open')
    worklet.emit({ audio: new Float32Array([0.2]), partial: false })
    await settle()

    const drained = vi.fn()
    api.stop(drained)
    await vi.advanceTimersByTimeAsync(180_100)
    await settle()
    expect(drained).toHaveBeenCalledTimes(1)
    expect(staleWorker.terminate).toHaveBeenCalledTimes(1)

    api = render('whisper')
    await api.start('system', 'fast', 'whisper', 'English')
    await settle()
    const replacementWorker = workers.at(-1)
    if (!replacementWorker || replacementWorker === staleWorker) throw new Error('replacement worker did not open')
    replacementWorker.emit({ type: 'ready', qualityDegraded: false })
    await settle()
    staleWorker.emit({ type: 'error', message: 'late stale failure' })
    staleWorker.emit({ type: 'text', text: 'late stale text', speaker: 'them' })
    await vi.advanceTimersByTimeAsync(1_000)
    await settle()
    api = render('whisper')

    expect(drained).toHaveBeenCalledTimes(1)
    expect(replacementWorker.terminate).not.toHaveBeenCalled()
    expect(api.error).toBeNull()
    expect(api.text()).not.toContain('late stale text')
  })

  it('abandons an old Stop watchdog without terminating a replacement session worker', async () => {
    const firstApi = await start('whisper')
    const firstWorklet = worklets.at(-1)
    const firstWorker = workers.at(-1)
    if (!firstWorklet || !firstWorker) throw new Error('first Whisper capture did not open')
    firstWorklet.emit({ audio: new Float32Array([0.2]), partial: false })
    await settle()
    const oldDrained = vi.fn()
    firstApi.stop(oldDrained)

    const replacementApi = render('whisper')
    await replacementApi.start('system', 'fast', 'whisper', 'English')
    await settle()
    const replacementWorker = workers.at(-1)
    if (!replacementWorker || replacementWorker === firstWorker) throw new Error('replacement worker did not open')
    replacementWorker.emit({ type: 'ready', qualityDegraded: false })
    await vi.advanceTimersByTimeAsync(180_100)
    await settle()

    expect(oldDrained).not.toHaveBeenCalled()
    expect(replacementWorker.terminate).not.toHaveBeenCalled()
  })

  it('releases the exact sealed channel hardware as soon as its ACK arrives', async () => {
    vi.mocked(window.toto.parakeetFeed).mockImplementation(() => new Promise(() => {}))
    const api = await start()
    const worklet = worklets.at(-1)
    const systemTrack = streams.find((entry) => entry.kind === 'system')?.track
    if (!worklet || !systemTrack) throw new Error('test system channel did not open')
    worklet.emit({ audio: new Float32Array([0.2]), partial: false })
    await settle()

    const drained = vi.fn()
    api.stop(drained)
    await vi.advanceTimersByTimeAsync(1)

    expect(systemTrack.stop).toHaveBeenCalledTimes(1)
    expect(drained).not.toHaveBeenCalled()
  })

  it('rejects an acquisition that resolves after Stop sealed the existing capture frontier', async () => {
    const displayResult = deferred<MediaStream>(() => makeStream('system'))
    getDisplayMediaImpl = () => displayResult.promise
    vi.mocked(window.toto.parakeetFeed).mockImplementation(() => new Promise(() => {}))
    let api = render()
    const startPromise = api.start('both', 'fast', 'parakeet', 'English', 801)
    await vi.waitFor(() => expect(worklets).toHaveLength(1))
    const micWorklet = worklets.at(-1)
    if (!micWorklet) throw new Error('test microphone channel did not open')
    micWorklet.emit({ audio: new Float32Array([0.2]), partial: false })
    await settle()

    api.stop()
    await vi.advanceTimersByTimeAsync(1)
    const lateSystem = makeStream('system')
    const lateTrack = streams.at(-1)?.track
    displayResult.resolve(lateSystem)
    await startPromise
    await settle()
    api = render()

    expect(lateTrack?.stop).toHaveBeenCalledTimes(1)
    expect(worklets).toHaveLength(1)
    expect(api.capturing).toBe(false)
  })

  it('rejects a recovery whose worklet module finishes loading during Stop drain', async () => {
    let resolveModule!: () => void
    vi.mocked(window.toto.parakeetFeed).mockImplementation(() => new Promise(() => {}))
    const api = await start('parakeet')
    const initialWorklet = worklets.at(-1)
    const initialTrack = streams.find((entry) => entry.kind === 'system')?.track
    if (!initialWorklet || !initialTrack) throw new Error('test system channel did not open')
    initialWorklet.emit({ audio: new Float32Array([0.2]), partial: false })
    await settle()

    addModuleImpl = () => new Promise((resolve) => void (resolveModule = resolve))
    initialTrack.onended?.()
    await vi.advanceTimersByTimeAsync(0) // the old channel hands over its buffered audio before it closes
    await settle()
    const recovery = streams.at(-1)
    expect(contexts).toHaveLength(2)

    api.stop()
    resolveModule()
    await settle()

    expect(recovery?.track.stop.mock.calls.length).toBeGreaterThanOrEqual(1)
    expect(contexts.at(-1)?.state).toBe('closed')
    expect(worklets).toHaveLength(1)
  })

  it('does not let a stale recovery close or publish over a replacement session', async () => {
    let resolveModule!: () => void
    let shouldBlockModule = true
    const firstApi = await start('parakeet')
    const initialTrack = streams.find((entry) => entry.kind === 'system')?.track
    if (!initialTrack) throw new Error('test system channel did not open')

    addModuleImpl = () => {
      if (!shouldBlockModule) return Promise.resolve()
      shouldBlockModule = false
      return new Promise((resolve) => void (resolveModule = resolve))
    }
    initialTrack.onended?.()
    await settle()
    const staleRecovery = streams.at(-1)
    firstApi.stop()

    const replacementApi = render()
    const replacementStart = replacementApi.start('system', 'fast', 'parakeet', 'English')
    await settle()
    const replacement = streams.at(-1)
    resolveModule()
    await replacementStart
    await settle()
    const current = render()

    expect(staleRecovery?.track.stop.mock.calls.length).toBeGreaterThanOrEqual(1)
    expect(replacement?.track.stop).not.toHaveBeenCalled()
    expect(worklets).toHaveLength(2)
    expect(current.capturing).toBe(true)
  })

  it('ignores a device-change debounce that originated before a mic-only replacement session', async () => {
    const firstApi = await start('parakeet')
    emitMediaDeviceEvent('devicechange')
    firstApi.stop()
    await vi.advanceTimersByTimeAsync(1)

    const replacementApi = render()
    await replacementApi.start('mic', 'fast', 'parakeet', 'English', 802)
    const streamsBeforeOldDebounce = streams.length
    const workletsBeforeOldDebounce = worklets.length
    await vi.advanceTimersByTimeAsync(800)
    await settle()

    expect(streams).toHaveLength(streamsBeforeOldDebounce)
    expect(worklets).toHaveLength(workletsBeforeOldDebounce)
    expect(streams.filter((entry) => entry.kind === 'system')).toHaveLength(1)
  })

  it('ignores an old permission result after Stop is replaced by a mic-only session', async () => {
    getDisplayMediaImpl = async () => {
      throw Object.assign(new Error('screen capture denied'), { name: 'NotAllowedError' })
    }
    let resolvePermission!: (value: { screenRecording: string }) => void
    getPermissionsImpl = () => new Promise((resolve) => void (resolvePermission = resolve))

    let firstApi = render()
    await firstApi.start('both', 'fast', 'parakeet', 'English', 803)
    firstApi = render() // refresh the registered permission effect with listening=true
    host.rerunEffect(1)
    getDisplayMediaImpl = async () => makeStream('system')
    await vi.advanceTimersByTimeAsync(3_000)
    await settle()
    expect(window.toto.getPermissions).toHaveBeenCalledTimes(1)

    firstApi.stop()
    await vi.advanceTimersByTimeAsync(1)
    const replacementApi = render()
    await replacementApi.start('mic', 'fast', 'parakeet', 'English', 804)
    const streamsBeforePermission = streams.length
    const workletsBeforePermission = worklets.length
    resolvePermission({ screenRecording: 'granted' })
    await settle()

    expect(streams).toHaveLength(streamsBeforePermission)
    expect(worklets).toHaveLength(workletsBeforePermission)
    expect(streams.filter((entry) => entry.kind === 'system')).toHaveLength(0)
  })

  it('M2-0429: the permission watcher replaces the mic-only note with the diagnosis and offers Repair', async () => {
    getDisplayMediaImpl = async () => {
      throw Object.assign(new Error('screen capture denied'), { name: 'NotAllowedError' })
    }
    getPermissionsImpl = async () => ({
      screenRecording: 'denied',
      screenDiagnosis: {
        state: 'not-effective',
        reasons: ['identity-changed'],
        action: 'repair',
        duplicates: [],
        grantedFor: { version: '1.9.6', cdhash: 'b'.repeat(40) },
        repairFailed: false
      }
    })

    let api = render()
    await api.start('both', 'fast', 'parakeet', 'English', 805)
    api = render() // refresh the registered permission effect with listening=true
    expect(api.captureDegraded).toMatchObject({ side: 'them', permission: true })
    expect(api.captureDegraded?.repair).toBeFalsy()
    host.rerunEffect(1)
    await vi.advanceTimersByTimeAsync(3_000)
    await settle()

    api = render()
    expect(window.toto.getPermissions).toHaveBeenCalledTimes(1)
    expect(api.captureDegraded).toMatchObject({ side: 'them', permission: true, repair: true })
    expect(api.captureDegraded?.note).toContain('belongs to Métis 1.9.6')
    expect(api.error).toBe(api.captureDegraded?.note)
    expect(streams.filter((entry) => entry.kind === 'system')).toHaveLength(0)
    api.stop()
    await vi.advanceTimersByTimeAsync(1)
  })

  it('retries Windows loopback in place without polling macOS Screen Recording permissions', async () => {
    platform.isWindows = true
    vi.stubGlobal('navigator', { ...navigator, platform: 'Win32' })
    getDisplayMediaImpl = async () => {
      throw Object.assign(new Error('synthetic loopback unavailable'), { name: 'NotAllowedError' })
    }
    let api = render()
    await api.start('both', 'fast', 'parakeet', 'English', 806)
    expect(streams.filter((entry) => entry.kind === 'system')).toHaveLength(0)
    expect(worklets).toHaveLength(1) // mic remains live while loopback is unavailable

    api = render()
    host.rerunEffect(1)
    getDisplayMediaImpl = async () => makeStream('system')
    await vi.advanceTimersByTimeAsync(3_000)
    await settle()

    expect(window.toto.getPermissions).not.toHaveBeenCalled()
    expect(streams.filter((entry) => entry.kind === 'system')).toHaveLength(1)
    expect(worklets).toHaveLength(2)
    expect(window.toto.setListeningState).toHaveBeenCalledTimes(1) // recovered, not a new meeting
    api.stop()
    await vi.advanceTimersByTimeAsync(1)
  })

  it('ignores a stale ACK and accepts only the active Stop request identity', async () => {
    sealMode.acknowledge = false
    const api = await start()
    const worklet = worklets.at(-1)
    if (!worklet) throw new Error('test worklet did not open')
    const drained = vi.fn()
    api.stop(drained)
    worklet.emit({ type: 'flush-ack', requestId: 'stale-stop' })
    await vi.advanceTimersByTimeAsync(100)
    expect(drained).not.toHaveBeenCalled()

    const request = worklet.posted.find(
      (message): message is { type: string; requestId: string } =>
        !!message && typeof message === 'object' && (message as { type?: string }).type === 'seal-and-flush'
    )
    expect(request?.requestId).toBeTruthy()
    worklet.emit({ type: 'flush-ack', requestId: request?.requestId })
    await settle()
    expect(drained).toHaveBeenCalledTimes(1)
  })

  it('finishes immediately when no capture channels or queued work exist', async () => {
    const api = render()
    const drained = vi.fn()
    api.stop(drained)
    await settle()
    expect(drained).toHaveBeenCalledTimes(1)
  })

  it('bounds a missing ACK and retains a truthful final-audio warning after teardown', async () => {
    sealMode.acknowledge = false
    let api = await start()
    const drained = vi.fn()
    api.stop(drained)
    await vi.advanceTimersByTimeAsync(3_999)
    expect(drained).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2)
    await settle()

    api = render()
    expect(drained).toHaveBeenCalledTimes(1)
    expect(api.error).toContain('final audio')
    expect(api.error).toContain('missing')
  })

  it('treats a closed worklet port as a truthful flush failure rather than a clean drain', async () => {
    sealMode.throwOnPost = true
    let api = await start()
    const drained = vi.fn()
    api.stop(drained)
    await settle()
    api = render()

    expect(drained).toHaveBeenCalledTimes(1)
    expect(api.error).toContain('final audio')
    expect(api.error).toContain('missing')
  })

  it('preserves an existing capture warning through otherwise-clean teardown', async () => {
    let resolveFirst!: (value: { text: string }) => void
    vi.mocked(window.toto.parakeetFeed)
      .mockImplementationOnce(() => new Promise((resolve) => void (resolveFirst = resolve)))
      .mockResolvedValue({ text: 'Queue drained.' })
    let api = await start()
    const worklet = worklets.at(-1)
    if (!worklet) throw new Error('test worklet did not open')
    for (let i = 0; i < 34; i++) worklet.emit({ audio: new Float32Array(8), partial: false })
    await settle()
    api = render()
    expect(api.error).toContain('Transcription fell behind')

    const drained = vi.fn()
    api.stop(drained)
    resolveFirst({ text: 'Queue drain started.' })
    for (let i = 0; i < 200; i++) await Promise.resolve()
    await vi.advanceTimersByTimeAsync(60)
    api = render()

    expect(drained).toHaveBeenCalledTimes(1)
    expect(api.error).toContain('Transcription fell behind')
  })

  it('cancels the pending flush deadline and abandons subscribers when the hook unmounts', async () => {
    sealMode.acknowledge = false
    const api = await start()
    const drained = vi.fn()
    api.stop(drained)

    host.unmount()

    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(4_001)
    expect(drained).not.toHaveBeenCalled()
  })

  it('settles every Stop subscriber once when the Whisper worker crashes during sealing', async () => {
    sealMode.delayMs = 1_000
    let api = await start('whisper')
    const worker = workers.at(-1)
    if (!worker) throw new Error('test worker did not open')
    const first = vi.fn()
    const second = vi.fn()
    api.stop(first)
    api.stop(second)

    worker.crash('decode worker crashed during final flush')
    await settle()
    api = render('whisper')
    expect(api.error).toContain('decode worker crashed during final flush')
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(5_000)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
  })
})

describe('M2-0535 Whisper initialization error ownership', () => {
  it.each([false, true])('surfaces a first-Listen load failure with prewarm=%s', async (prewarm) => {
    const api = render('whisper')
    if (prewarm) await settle()
    const warmWorker = workers[0]
    await api.start('system', 'fast', 'whisper', 'English')
    await settle()
    const worker = workers.at(-1)!
    if (prewarm) expect(worker).toBe(warmWorker)
    expect(worker.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'init' }))

    worker.emit({ type: 'error', message: BUNDLE_REPAIR })
    await settle()
    expect(render('whisper')).toMatchObject({ error: BUNDLE_REPAIR, loading: false, listening: true })
  })

  it.each([false, true])('keeps an early load failure through capture admission (degraded=%s)', async (degraded) => {
    let resolveDisplay!: (stream: MediaStream) => void
    getDisplayMediaImpl = () =>
      new Promise((resolve) => {
        resolveDisplay = resolve
      })
    if (degraded)
      getUserMediaImpl = async () => {
        throw new Error('Synthetic microphone unavailable')
      }
    const starting = render('whisper').start(degraded ? 'both' : 'system', 'fast', 'whisper', 'English')
    await settle()
    const worker = workers.at(-1)!
    expect(worker.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'init' }))
    worker.emit({ type: 'error', message: BUNDLE_REPAIR })
    await settle()
    expect(render('whisper')).toMatchObject({ error: BUNDLE_REPAIR, loading: false })

    resolveDisplay(makeStream('system'))
    await starting
    await settle()
    const api = render('whisper')
    expect(api).toMatchObject({ error: BUNDLE_REPAIR, loading: false, listening: true, capturing: true })
    if (degraded) expect(api.captureDegraded).toMatchObject({ side: 'you', permission: false })
    else expect(api.captureDegraded).toBeNull()
  })

  it('keeps a pending network retry through capture admission until the replacement is ready', async () => {
    let resolveDisplay!: (stream: MediaStream) => void
    getDisplayMediaImpl = () =>
      new Promise((resolve) => {
        resolveDisplay = resolve
      })
    const starting = render('whisper').start('system', 'fast', 'whisper', 'English')
    await settle()
    const retired = workers.at(-1)!
    retired.emit({ type: 'error', message: 'Failed to fetch' })
    await settle()
    const retry = workers.at(-1)!
    expect(retry).not.toBe(retired)
    expect(render('whisper')).toMatchObject({ error: 'Back online. Restarting the speech model…', loading: true })

    resolveDisplay(makeStream('system'))
    await starting
    await settle()
    expect(render('whisper')).toMatchObject({
      error: 'Back online. Restarting the speech model…',
      loading: true,
      capturing: true
    })
    retry.emit({ type: 'ready', qualityDegraded: false })
    await settle()
    expect(render('whisper')).toMatchObject({ error: null, loading: false })
  })

  it('surfaces a load failure with queued audio without dispatching an unready decode', async () => {
    const api = render('whisper')
    await settle()
    await api.start('system', 'fast', 'whisper', 'English')
    await settle()
    worklets.at(-1)!.emit({ audio: Float32Array.from([0.2]), partial: false })
    const worker = workers.at(-1)!
    worker.emit({ type: 'error', message: BUNDLE_REPAIR })
    await settle()

    expect(render('whisper')).toMatchObject({ error: BUNDLE_REPAIR, loading: false, listening: true })
    expect(worker.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'audio' }), expect.anything())
  })

  it('retries a first-Listen network load failure and surfaces a repair failure from the replacement', async () => {
    await render('whisper').start('system', 'fast', 'whisper', 'English')
    await settle()
    const retired = workers.at(-1)!
    retired.emit({ type: 'error', message: 'Failed to fetch' })
    await settle()
    const retry = workers.at(-1)!
    expect(retry).not.toBe(retired)
    expect(retired.terminate).toHaveBeenCalledOnce()
    expect(retry.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'init' }))
    expect(render('whisper').error).toBe('Back online. Restarting the speech model…')

    retired.emit({ type: 'error', message: 'Retired worker error' })
    expect(render('whisper').error).toBe('Back online. Restarting the speech model…')
    retry.emit({ type: 'error', message: BUNDLE_REPAIR })
    await settle()
    expect(render('whisper')).toMatchObject({ error: BUNDLE_REPAIR, loading: false })
  })

  it('surfaces a Whisper initialization failure after Parakeet startup rejects', async () => {
    vi.mocked(window.toto.parakeetStatus).mockRejectedValueOnce(new Error('Synthetic unavailable Parakeet'))
    await render('parakeet').start('system', 'fast', 'parakeet', 'English')
    await settle()
    const worker = workers.at(-1)!
    expect(worker.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'init' }))
    worker.emit({ type: 'error', message: BUNDLE_REPAIR })
    await settle()
    expect(render('parakeet')).toMatchObject({ error: BUNDLE_REPAIR, loading: false, listening: true })
  })

  it('still ignores a stale decode error when session two reuses a ready worker before its first window', async () => {
    const first = await start('whisper')
    const worker = workers.at(-1)!
    worklets.at(-1)!.emit({ audio: Float32Array.from([0.2]), partial: false })
    worker.emit({ type: 'text', text: 'Synthetic first meeting.', speaker: 'them' })
    await settle()
    first.stop()
    await vi.advanceTimersByTimeAsync(100)
    expect(render('whisper').listening).toBe(false)

    await render('whisper').start('system', 'fast', 'whisper', 'English')
    await settle()
    expect(workers.at(-1)).toBe(worker)
    worker.emit({ type: 'error', message: 'Late previous-session decode error' })
    expect(render('whisper').error).toBeNull()
  })

  it('keeps a replacement Apple session ready when an old Apple fallback lookup resolves', async () => {
    let resolveBundled!: (bundled: boolean) => void
    vi.mocked(window.toto.asrBundled).mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveBundled = resolve
        })
    )
    vi.mocked(window.toto.appleSpeechFeed).mockRejectedValue(new Error('Synthetic native rejection'))
    await start('apple')
    const oldWorklet = worklets.at(-1)!
    for (let i = 0; i < 3; i++) {
      oldWorklet.emit({ audio: Float32Array.from([0.2]), partial: false })
      await settle()
    }
    expect(window.toto.asrBundled).toHaveBeenCalledOnce()
    expect(workers).toHaveLength(0)

    vi.mocked(window.toto.appleSpeechFeed).mockResolvedValue({ text: '', name: undefined })
    await render('apple').start('system', 'fast', 'apple', 'English')
    await settle()
    resolveBundled(true)
    await settle()
    worklets.at(-1)!.emit({ audio: Float32Array.from([0.3]), partial: false })
    await settle()

    expect(window.toto.appleSpeechFeed).toHaveBeenCalledTimes(4)
    expect(workers).toHaveLength(0)
    expect(render('apple')).toMatchObject({ error: null, loading: false, listening: true })
  })

  it('keeps a Parakeet session on Parakeet through repeated window failures: each window retries once, Whisper never starts', async () => {
    vi.mocked(window.toto.parakeetFeed).mockRejectedValue(new Error('Synthetic native rejection'))
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await start('parakeet')
      const worklet = worklets.at(-1)!
      for (let i = 0; i < 4; i++) {
        worklet.emit({ audio: Float32Array.from([0.2]), partial: false })
        await settle()
        await settle()
      }
      expect(window.toto.asrBundled).not.toHaveBeenCalled()
      expect(workers).toHaveLength(0)
      expect(vi.mocked(window.toto.parakeetFeed)).toHaveBeenCalledTimes(8)

      vi.mocked(window.toto.parakeetFeed).mockResolvedValue({ text: 'Back again.', name: undefined })
      worklet.emit({ audio: Float32Array.from([0.2]), partial: false })
      await settle()
      await settle()
      const api = render('parakeet')
      expect(api.lines).toContainEqual(expect.objectContaining({ text: 'Back again.' }))
      expect(api).toMatchObject({ listening: true, error: null })
      expect(workers).toHaveLength(0)
    } finally {
      warning.mockRestore()
    }
  })

  it('never abandons Parakeet for a run of empty results on flowing audio', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await start('parakeet')
      const worklet = worklets.at(-1)!
      for (let i = 0; i < 8; i++) {
        worklet.emit({ audio: Float32Array.from([0.2]), partial: false })
        await settle()
      }
      expect(window.toto.asrBundled).not.toHaveBeenCalled()
      expect(workers).toHaveLength(0)
    } finally {
      warning.mockRestore()
    }
  })

  it('does not inherit Parakeet readiness into a fresh Whisper worker after Stop', async () => {
    const first = await start('parakeet')
    first.stop()
    await vi.advanceTimersByTimeAsync(100)
    expect(render('parakeet').listening).toBe(false)

    await render('whisper').start('system', 'fast', 'whisper', 'English')
    await settle()
    const worker = workers.at(-1)!
    expect(render('whisper').loading).toBe(true)
    worklets.at(-1)!.emit({ audio: Float32Array.from([0.2]), partial: false })
    expect(worker.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'audio' }), expect.anything())
    worker.emit({ type: 'error', message: BUNDLE_REPAIR })
    await settle()
    expect(render('whisper')).toMatchObject({ error: BUNDLE_REPAIR, loading: false, listening: true })
  })
})

describe('on-device fallback after cloud speech fails (LS-2)', () => {
  const STARTED = 1_700_000_000_000
  const notReadyCapability = {
    disclosureVersion: 'cloud-speech-v1' as const,
    selected: null,
    allowed: [],
    ready: false as const,
    refusal: 'NOT_READY' as const
  }

  /** A lean package: the speech-pack snapshot says what the backup is doing, and the route report is observable. */
  function stubBackup(state: string, bytesDone = 100): void {
    Object.assign(window.toto as object, {
      speechPackState: vi.fn(async () => ({ backup: { state, bytesDone, bytesTotal: 100 } })),
      getSettings: vi.fn(async () => ({ localSpeechPack: 'offered' })),
      speechRouteSwitched: vi.fn(async () => true)
    })
  }
  const reports = (): unknown[] =>
    vi
      .mocked((window.toto as unknown as { speechRouteSwitched: () => Promise<boolean> }).speechRouteSwitched)
      .mock.calls.map((call) => (call as unknown[])[0])

  async function failFrame(rejection: unknown): Promise<void> {
    const request = vi.mocked(window.toto.cloudSpeechStart).mock.calls[0]?.[0]
    if (!request) throw new Error('expected an active broker capture')
    if (rejection instanceof Error) vi.mocked(window.toto.cloudSpeechFrame).mockRejectedValue(rejection)
    else
      vi.mocked(window.toto.cloudSpeechFrame).mockResolvedValue({
        ok: false,
        code: rejection as 'CONSENT',
        captureId: request.captureId,
        captureGeneration: request.capture.generation
      })
    worklets[0]!.emit({
      type: 'pcm-frame',
      sequence: 1,
      sampleOffset: 0,
      sampleRate: 16_000,
      audio: new Float32Array(1_600)
    })
    await settle()
  }

  beforeEach(() => liveSpeechRoute.clear())
  afterEach(() => liveSpeechRoute.clear())

  it('keeps cloud speech when the cloud stays healthy: nothing is switched, reported or loaded', async () => {
    stubBackup('ready')
    const api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'English', STARTED, brokerConsent)
    await settle()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(renderBroker()).toMatchObject({ listening: true, capturing: true, ready: true, error: null })
    expect(window.toto.cloudSpeechStart).toHaveBeenCalledOnce()
    expect(window.toto.parakeetStatus).not.toHaveBeenCalled()
    expect(reports()).toEqual([])
    expect(liveSpeechRoute.get()).toBeNull()
  })

  it('continues the same meeting on Parakeet, exactly once, after a mid-meeting transport failure', async () => {
    stubBackup('ready')
    const api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'English', STARTED, brokerConsent)
    await settle()
    await vi.advanceTimersByTimeAsync(90_000)

    await failFrame(new Error('synthetic frame transport failure'))
    await vi.waitFor(() => expect(renderBroker()).toMatchObject({ ready: true, error: ON_DEVICE_FALLBACK_NOTE }))
    await settle() // a queued window waits for the model load before it is decoded

    const after = renderBroker()
    expect(after).toMatchObject({ listening: true, capturing: true, loading: false })
    // The cloud session closed, the meeting did not: no stop, no new admission, same meeting id.
    expect(window.toto.cloudSpeechCancel).toHaveBeenCalledOnce()
    expect(cloudSpeechListeners.size).toBe(0) // the retired controller no longer listens for provider events
    expect(window.toto.setListeningState.mock.calls).toEqual([[true, STARTED]])
    // The streams were kept and both channels were reopened as ordinary local channels.
    expect(streams[0]?.track.stop).not.toHaveBeenCalled()
    expect(worklets).toHaveLength(2)
    expect(contexts[0]?.state).toBe('closed')
    expect(window.toto.parakeetStatus).toHaveBeenCalled()
    // Metadata and a live note, never a transcript line.
    expect(after.lines).toEqual([])
    expect(reports()).toEqual([{ startedAt: STARTED, phase: 'mid', code: 'TRANSPORT', fromMs: 90_000 }])
    expect(liveSpeechRoute.get()).toEqual({ startedAt: STARTED, route: speechRouteAfterSwitch(90_000) })

    // The meeting now transcribes on-device.
    worklets[1]!.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    expect(window.toto.parakeetFeed).toHaveBeenCalled()

    // A late event from the retired cloud session is ignored, and there is no switch back.
    for (const listener of cloudSpeechListeners) listener({ type: 'capture-ceiling' } as unknown as CloudSpeechEvent)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(window.toto.cloudSpeechStart).toHaveBeenCalledOnce()
    expect(reports()).toHaveLength(1)
    expect(renderBroker()).toMatchObject({ listening: true, ready: true })

    // The meeting stays on Parakeet until it ends; the next meeting starts on cloud again.
    renderBroker().stop()
    await vi.advanceTimersByTimeAsync(100)
    expect(renderBroker().listening).toBe(false)
    await renderBroker().start('mic', 'fast', 'cloud', 'English', STARTED + 1, brokerConsent)
    await settle()
    expect(window.toto.cloudSpeechStart).toHaveBeenCalledTimes(2)
    expect(liveSpeechRoute.get()).toBeNull()
  })

  it('does not switch for a consent refusal: the meeting stops as today and Parakeet is never touched', async () => {
    stubBackup('ready')
    const api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'English', STARTED, brokerConsent)
    await settle()
    await failFrame('CONSENT')
    expect(renderBroker()).toMatchObject({ listening: false, error: 'Cloud speech stopped safely (CONSENT).' })
    expect(window.toto.parakeetStatus).not.toHaveBeenCalled()
    expect(reports()).toEqual([])
  })

  it('stops as today on a mid-meeting failure while the backup is not ready', async () => {
    stubBackup('downloading', 40)
    const api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'English', STARTED, brokerConsent)
    await settle()
    await failFrame(new Error('synthetic frame transport failure'))
    expect(renderBroker()).toMatchObject({ listening: false, error: 'Cloud speech stopped safely (TRANSPORT).' })
    expect(window.toto.parakeetStatus).not.toHaveBeenCalled()
    expect(reports()).toEqual([])
  })

  it('starts the same meeting on Parakeet when the cloud route is not ready at start and the backup is ready', async () => {
    stubBackup('ready')
    vi.mocked(window.toto.cloudSpeechCapability).mockResolvedValueOnce(notReadyCapability)
    const api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'English', STARTED, brokerConsent)
    await vi.waitFor(() => expect(renderBroker()).toMatchObject({ ready: true, error: ON_DEVICE_FALLBACK_NOTE }))
    expect(renderBroker()).toMatchObject({ listening: true, capturing: true })
    expect(window.toto.cloudSpeechStart).not.toHaveBeenCalled()
    expect(window.toto.setListeningState.mock.calls).toEqual([[true, STARTED]])
    expect(reports()).toEqual([{ startedAt: STARTED, phase: 'start', code: 'NOT_READY', fromMs: 0 }])
    expect(liveSpeechRoute.get()?.route).toEqual(speechRouteAfterSwitch(0))
  })

  it('says how far the backup is, and starts no Parakeet, when the cloud route is not ready at start and it is downloading', async () => {
    stubBackup('downloading', 42)
    vi.mocked(window.toto.cloudSpeechCapability).mockResolvedValueOnce(notReadyCapability)
    const api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'English', STARTED, brokerConsent)
    await settle()
    expect(renderBroker()).toMatchObject({
      listening: false,
      error: "Couldn't reach cloud speech. The on-device backup is still downloading (42%); try again in a few minutes."
    })
    expect(window.toto.parakeetStatus).not.toHaveBeenCalled()
    expect(reports()).toEqual([])
  })

  it('keeps the old start refusal on a package that bundles Parakeet', async () => {
    vi.mocked(window.toto.cloudSpeechCapability).mockResolvedValueOnce(notReadyCapability)
    const api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'English', STARTED, brokerConsent)
    await settle()
    expect(renderBroker()).toMatchObject({ listening: false, error: 'Cloud speech stopped safely (NOT_READY).' })
    expect(window.toto.parakeetStatus).not.toHaveBeenCalled()
  })

  it('starts on Parakeet, with no cloud session at all, for a start the flow marked as on-device', async () => {
    stubBackup('ready')
    const ack = onDeviceStartAcknowledgement('deepgram-nova3', ['microphone'], 'TRANSPORT')
    const api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'English', STARTED, ack)
    await vi.waitFor(() => expect(renderBroker()).toMatchObject({ ready: true, capturing: true }))
    expect(renderBroker().error).toBe(ON_DEVICE_FALLBACK_NOTE)
    expect(window.toto.cloudSpeechCapability).not.toHaveBeenCalled()
    expect(window.toto.cloudSpeechStart).not.toHaveBeenCalled()
    expect(window.toto.cloudSttStart).not.toHaveBeenCalled()
    expect(window.toto.parakeetStatus).toHaveBeenCalled()
    expect(reports()).toEqual([{ startedAt: STARTED, phase: 'start', code: 'TRANSPORT', fromMs: 0 }])
    worklets[0]!.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    expect(window.toto.parakeetFeed).toHaveBeenCalled()
  })

  it('continues on Parakeet when a legacy cloud track is lost for good and the backup is ready', async () => {
    stubBackup('ready')
    const api = renderWithEnterprise('cloud', undefined)
    await api.start('mic', 'fast', 'cloud', 'English', STARTED)
    await settle()
    const onError = vi.mocked(window.toto.onCloudSttError).mock.calls.at(-1)?.[0]
    if (!onError) throw new Error('expected the cloud track listener')
    await vi.advanceTimersByTimeAsync(30_000)

    onError('gave up', { channel: 'you', recovering: false })
    onError('gave up', { channel: 'them', recovering: false })
    await vi.waitFor(() => expect(reports()).toHaveLength(1))
    await vi.waitFor(() => expect(window.toto.parakeetStatus).toHaveBeenCalled())
    await settle()

    const after = renderWithEnterprise('cloud', undefined)
    expect(after).toMatchObject({ listening: true, ready: true, error: ON_DEVICE_FALLBACK_NOTE, captureDegraded: null })
    expect(window.toto.cloudSttStop).toHaveBeenCalledWith(expect.objectContaining({ force: true }))
    expect(reports()).toEqual([{ startedAt: STARTED, phase: 'mid', code: 'TRANSPORT', fromMs: 30_000 }])
    expect(after.lines).toEqual([])
  })

  it('keeps the lost-track note and keeps listening when the backup is not ready', async () => {
    stubBackup('failed', 10)
    const api = renderWithEnterprise('cloud', undefined)
    await api.start('mic', 'fast', 'cloud', 'English', STARTED)
    await settle()
    const onError = vi.mocked(window.toto.onCloudSttError).mock.calls.at(-1)?.[0]
    if (!onError) throw new Error('expected the cloud track listener')
    onError('gave up', { channel: 'you', recovering: false })
    await settle()
    expect(renderWithEnterprise('cloud', undefined)).toMatchObject({
      listening: true,
      error: cloudTrackLostMessage('you')
    })
    expect(reports()).toEqual([])
  })

  it('falls back from a refused legacy cloud start when the backup is ready, and says how far it is when it is not', async () => {
    vi.mocked(window.toto.cloudSttStart).mockResolvedValue({
      ok: false,
      code: 'CONNECT',
      error: 'getaddrinfo ENOTFOUND'
    })
    stubBackup('ready')
    const api = renderWithEnterprise('cloud', undefined)
    await api.start('mic', 'fast', 'cloud', 'English', STARTED)
    await vi.waitFor(() => expect(reports()).toHaveLength(1))
    await settle()
    expect(renderWithEnterprise('cloud', undefined)).toMatchObject({
      listening: true,
      ready: true,
      error: ON_DEVICE_FALLBACK_NOTE
    })
    expect(reports()).toEqual([{ startedAt: STARTED, phase: 'start', code: 'TRANSPORT', fromMs: expect.any(Number) }])
  })

  it('shows the lean downloading copy for a refused legacy cloud start while the backup is still on its way', async () => {
    vi.mocked(window.toto.cloudSttStart).mockResolvedValue({
      ok: false,
      code: 'CONNECT',
      error: 'getaddrinfo ENOTFOUND'
    })
    stubBackup('downloading', 42)
    const api = renderWithEnterprise('cloud', undefined)
    await api.start('mic', 'fast', 'cloud', 'English', STARTED)
    await settle()
    expect(renderWithEnterprise('cloud', undefined).error).toBe(
      cloudSpeechStartMessage('CONNECT', { state: 'downloading', pct: 42 })
    )
    expect(renderWithEnterprise('cloud', undefined).error).toMatch(/\(42%\)/)
    expect(window.toto.parakeetStatus).not.toHaveBeenCalled()
  })

  it('never falls back under a managed cloud-only profile, even with a ready backup', async () => {
    stubBackup('ready')
    vi.mocked(window.toto.cloudSttStart).mockResolvedValue({
      ok: false,
      code: 'CONNECT',
      error: 'getaddrinfo ENOTFOUND'
    })
    const api = render('cloud') // render('cloud') carries the managed cloud-only profile
    await api.start('mic', 'fast', 'cloud', 'English', STARTED)
    await settle()
    expect(render('cloud').error).toBe(cloudSpeechStartMessage('CONNECT', { state: 'ready', pct: 100 }))
    expect(window.toto.parakeetStatus).not.toHaveBeenCalled()
    expect(reports()).toEqual([])
  })
})

describe('METIS-MAC-LISTEN-CRASH missing Whisper runtime', () => {
  it('fails the Listen start closed when the native sidecar and Whisper runtime are missing', async () => {
    failNativeWhisper = true
    vi.mocked(window.toto.parakeetStatus).mockResolvedValue({ ready: false, addonError: 'native addon unavailable' })
    vi.mocked(window.toto.parakeetEnsure).mockResolvedValue({
      ok: false,
      error: 'native helper exited during decode (code 1)'
    })
    const crashes: unknown[] = []
    const onCrash = (reason: unknown): void => {
      crashes.push(reason)
    }
    process.on('unhandledRejection', onCrash)
    try {
      const api = render('parakeet')
      await api.start('mic', 'fast', 'parakeet', 'English', 42)
      await settle()
      const seen = render('parakeet')
      expect(crashes).toEqual([])
      expect(workers).toHaveLength(0)
      expect(seen.listening).toBe(false)
      expect(seen.capturing).toBe(false)
      expect(seen.loading).toBe(false)
      expect(seen.error).toBe(WHISPER_RUNTIME_MISSING)
      expect(window.toto.parakeetEnsure).toHaveBeenCalledTimes(1)
      expect(vi.mocked(window.toto.setListeningState).mock.calls.filter(([on]) => on === false)).toHaveLength(1)
      await settle()
      expect(crashes).toEqual([])
      expect(workers).toHaveLength(0)
      expect(window.toto.parakeetEnsure).toHaveBeenCalledTimes(1)
    } finally {
      process.off('unhandledRejection', onCrash)
    }
  })
})
