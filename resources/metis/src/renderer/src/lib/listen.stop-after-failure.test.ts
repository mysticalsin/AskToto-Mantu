/**
 * Stop after a speech engine failure (PE-4, PE-5): a Whisper engine that never loaded has nothing to drain,
 * so Stop ends at once and clears the speech error, while a healthy engine still gets its full drain.
 *
 * Same small React/Web Audio boundary as listen.stop-drain.test.ts: capture and native ASR are mocked, the
 * stop, queue, transcript and error behaviour is the real useListen code.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUNDLE_REPAIR_MEETING } from '@shared/bundle-response'
import type { ScreenDiagnosis } from '@shared/screen-permission'
import type { MeetingMicCaptureRevoked } from '@shared/ipc'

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
  sequence?: number
  sampleOffset?: number
  audio?: Float32Array
  sampleRate?: number
  partial?: boolean
}

let worklets: FakeAudioWorkletNode[] = []
let workers: FakeWorker[] = []
let getPermissionsImpl: () => Promise<{ screenRecording?: string; screenDiagnosis?: ScreenDiagnosis }>
type MediaDeviceListener = () => void
let mediaDeviceListeners = new Map<string, Set<MediaDeviceListener>>()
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

type FakeTrack = {
  stop: ReturnType<typeof vi.fn>
  onended: (() => void) | null
  readyState: string
  applyConstraints: () => Promise<void>
}

function makeStream(): MediaStream {
  const track: FakeTrack = {
    stop: vi.fn(),
    onended: null,
    readyState: 'live',
    applyConstraints: async () => {}
  }
  return {
    getTracks: () => [track],
    getAudioTracks: () => [track]
  } as unknown as MediaStream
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
      const requestId = String((message as { requestId?: unknown }).requestId ?? '')
      setTimeout(() => {
        this.emit({ type: 'flush-ack', requestId, finalSequence: 0, finalSampleOffset: 0 })
      }, 0)
    }
  }

  constructor() {
    worklets.push(this)
  }

  emit(message: WorkletMessage): void {
    const event = {
      data: message.audio ? { sampleRate: 16000, ...message } : message
    } as MessageEvent<WorkletMessage>
    this.port.onmessage?.(event)
    for (const listener of this.messageListeners) listener(event)
  }

  connect(): void {}
  disconnect(): void {}
}

class FakeAudioContext {
  sampleRate = 16000
  state = 'running'
  destination = {}
  onstatechange: (() => void) | null = null
  audioWorklet = { addModule: vi.fn(async () => {}) }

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
    workers.push(this)
  }
  emit(message: { type: string; qualityDegraded?: boolean; message?: string }): void {
    this.onmessage?.({ data: message } as MessageEvent)
  }
}

const { useListen } = await import('./listen')
type ListenApi = ReturnType<typeof useListen>

function render(engine: 'parakeet' | 'whisper' = 'whisper'): ListenApi {
  host.beginRender()
  const api = useListen(undefined, undefined, undefined, '', undefined, engine, 'fast')
  return {
    ...api,
    start: (...args: Parameters<ListenApi['start']>) => trackStarted(api.start(...args))
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

async function start(): Promise<ListenApi> {
  const api = render('whisper')
  await api.start('system', 'fast', 'whisper', 'English')
  await settle()
  workers.at(-1)?.emit({ type: 'ready', qualityDegraded: false })
  await settle()
  return api
}

beforeEach(() => {
  platform.isWindows = false
  host.reset()
  worklets = []
  workers = []
  inputSessionCounter = 0
  meetingGrants = []
  revokedMeetingGrantIds = new Set()
  meetingRevocationListeners = new Set()
  getPermissionsImpl = async () => ({ screenRecording: 'denied' })
  mediaDeviceListeners = new Map()
  startedTasks = new Set()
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
      hide: vi.fn(async () => {}),
      setListeningState: vi.fn(async (_listening: boolean, _startedAt?: number) => true),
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
      getPermissions: vi.fn(() => getPermissionsImpl())
    },
    addEventListener: () => {},
    removeEventListener: () => {}
  })
  vi.stubGlobal('navigator', {
    platform: 'MacIntel',
    onLine: true,
    mediaDevices: {
      getUserMedia: async () => makeStream(),
      getDisplayMedia: async () => makeStream(),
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

describe('stop after a speech engine failure (PE-4, PE-5)', () => {
  async function stoppedAfter(ms: number): Promise<ListenApi> {
    render('whisper').stop()
    await vi.advanceTimersByTimeAsync(ms)
    return render('whisper')
  }

  it('ends at once and clears the speech error when the engine failed to load', async () => {
    await render('whisper').start('system', 'fast', 'whisper', 'English')
    await settle()
    workers.at(-1)!.emit({ type: 'error', message: BUNDLE_REPAIR_MEETING })
    await settle()
    worklets.at(-1)!.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    expect(render('whisper')).toMatchObject({ error: BUNDLE_REPAIR_MEETING, listening: true })
    expect(await stoppedAfter(2_000)).toMatchObject({ listening: false, error: null })
  })

  it('still waits for a healthy engine that is working through the queue', async () => {
    await start()
    worklets.at(-1)!.emit({ audio: Float32Array.from([0.2]), partial: false })
    await settle()
    expect((await stoppedAfter(15_000)).listening).toBe(true)
  })
})
