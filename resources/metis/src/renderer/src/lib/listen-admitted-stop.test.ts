/**
 * Stop flushes admitted speech that overflowed the live cap.
 *
 * The assertion lives here so listen.stop-drain.test.ts stays at its baseline length.
 * Tokens are synthetic window ids (w01), not speech. parakeetFeed is the decode the test holds.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
  const slot = <T>(initial: T): { current: T } => {
    const i = cursor++
    if (!slots[i]) slots[i] = { current: initial }
    return slots[i] as { current: T }
  }
  return {
    useRef: slot,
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
    },
    reset(): void {
      slots = []
      cursor = 0
    }
  }
})

vi.mock('react', () => ({
  useRef: <T>(initial: T) => host.useRef(initial),
  useState: <T>(initial: T) => host.useState(initial),
  useEffect: () => {},
  useCallback: <T>(fn: T) => fn,
  useMemo: <T>(fn: () => T) => fn()
}))

type WorkletMessage = {
  type?: string
  requestId?: string
  finalSequence?: number
  finalSampleOffset?: number
  audio?: Float32Array
  partial?: boolean
}

let worklets: FakeAudioWorkletNode[] = []

class FakeAudioWorkletNode {
  port = {
    onmessage: null as ((event: MessageEvent<WorkletMessage>) => void) | null,
    postMessage: (message: unknown): void => {
      if (!message || typeof message !== 'object') return
      if ((message as { type?: string }).type !== 'seal-and-flush') return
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
    const data = message.audio ? { sampleRate: 16000, ...message } : message
    this.port.onmessage?.({ data } as MessageEvent<WorkletMessage>)
  }

  connect(): void {}
  disconnect(): void {}
}

class FakeAudioContext {
  sampleRate = 16000
  state = 'running'
  destination = {}
  onstatechange: (() => void) | null = null
  audioWorklet = { addModule: async (): Promise<void> => {} }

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

  async close(): Promise<void> {}
  async suspend(): Promise<void> {}
  async resume(): Promise<void> {}
}

class FakeWorker {
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  postMessage(): void {}
  terminate(): void {}
}

const { useListen } = await import('./listen')
type ListenApi = ReturnType<typeof useListen>

const fixedNow = 1_700_000_000_000

function render(): ListenApi {
  host.beginRender()
  return useListen(() => {}, undefined, undefined, '', undefined, 'parakeet', 'fast')
}

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

async function start(): Promise<ListenApi> {
  const api = render()
  await api.start('system', 'fast', 'parakeet', 'English')
  await settle()
  const started = render()
  if (worklets.length === 0 || !started.listening) {
    throw new Error(`listen did not open: ${started.error ?? 'silent'} (${worklets.length} worklets)`)
  }
  return started
}

beforeEach(() => {
  host.reset()
  worklets = []
  platform.isWindows = false
  vi.useFakeTimers()
  vi.setSystemTime(fixedNow)

  const track = {
    stop: () => {},
    onended: null as (() => void) | null,
    onmute: null as (() => void) | null,
    onunmute: null as (() => void) | null,
    muted: false,
    readyState: 'live',
    kind: 'audio',
    applyConstraints: async () => {},
    getSettings: () => ({ sampleRate: 48000, channelCount: 1 })
  }
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track]
  }
  const url = URL as typeof URL & {
    createObjectURL?: (blob: Blob) => string
    revokeObjectURL?: (url: string) => void
  }
  if (typeof url.createObjectURL !== 'function') url.createObjectURL = () => 'blob:listen-worklet'
  if (typeof url.revokeObjectURL !== 'function') url.revokeObjectURL = () => {}

  vi.stubGlobal('window', {
    toto: {
      setListeningState: vi.fn(async () => true),
      armAudio: vi.fn(async () => {}),
      parakeetStatus: vi.fn(async () => ({ ready: true, addonError: null })),
      parakeetEnsure: vi.fn(async () => ({ ok: true })),
      onParakeetProgress: () => () => {},
      parakeetFeed: vi.fn(async () => ({ text: '' })),
      appleSpeechFeed: vi.fn(async () => ({ text: '' })),
      asrBundled: vi.fn(async () => true),
      speakerEmbed: vi.fn(async () => ({ name: undefined })),
      onMeetingMicCaptureRevoked: () => () => {},
      meetingMicAdmission: vi.fn(async () => ({ captureId: 'cap-1' })),
      confirmMeetingMicCapture: vi.fn(async () => true),
      releaseMeetingMicCapture: vi.fn(async () => true),
      getPermissions: vi.fn(async () => ({ screenRecording: 'granted' }))
    },
    addEventListener: () => {},
    removeEventListener: () => {}
  })
  vi.stubGlobal('navigator', {
    platform: 'MacIntel',
    onLine: true,
    mediaDevices: {
      getUserMedia: async () => stream,
      getDisplayMedia: async () => stream,
      addEventListener: () => {},
      removeEventListener: () => {}
    }
  })
  vi.stubGlobal('AudioContext', FakeAudioContext)
  vi.stubGlobal('AudioWorkletNode', FakeAudioWorkletNode)
  vi.stubGlobal('Worker', FakeWorker)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function flushAdmittedOnStop(): Promise<void> {
  const pending: Array<(value: { text: string }) => void> = []
  vi.mocked(window.toto.parakeetFeed).mockImplementation(
    () =>
      new Promise((resolve) => {
        pending.push(resolve)
      })
  )
  let api = await start()
  const worklet = worklets.at(-1)
  if (!worklet) throw new Error('test worklet did not open')
  for (let i = 0; i < 34; i += 1) {
    const audio = new Float32Array(16 + i)
    audio.fill(0.2)
    audio[0] = 0.2 + (i + 1) / 1000
    worklet.emit({ audio, partial: false })
  }
  await settle()
  api = render()
  expect(api.error).toBeNull()

  const drained = vi.fn()
  api.stop(drained)
  const tokens: string[] = []
  for (let i = 0; i < 34; i += 1) {
    const token = `w${String(i + 1).padStart(2, '0')}`
    tokens.push(token)
    for (let spin = 0; spin < 40 && pending.length <= i; spin += 1) await Promise.resolve()
    const resolveFeed = pending[i]
    if (!resolveFeed) throw new Error(`admitted window ${token} was never decoded`)
    resolveFeed({ text: token })
    for (let spin = 0; spin < 40; spin += 1) await Promise.resolve()
  }
  expect(drained).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(120)
  await settle()
  api = render()

  expect(drained).toHaveBeenCalledTimes(1)
  const committed = api.lines.filter((line) => line.provisional !== true).map((line) => line.text)
  expect(committed).toEqual(tokens)
  expect(api.error).toBeNull()
}

describe('admitted overflow survives stop', () => {
  it('flushes 34 admitted windows on stop without a skipped-audio warning', async () => {
    await flushAdmittedOnStop()
  })

  it('flushes 34 admitted windows on stop without a skipped-audio warning on Windows', async () => {
    platform.isWindows = true
    await flushAdmittedOnStop()
  })

  it('drops a silent window that arrives after admitted speech overflowed', async () => {
    const pending: Array<(value: { text: string }) => void> = []
    vi.mocked(window.toto.parakeetFeed).mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(resolve)
        })
    )
    let api = await start()
    const worklet = worklets.at(-1)
    if (!worklet) throw new Error('test worklet did not open')
    for (let i = 0; i < 34; i += 1) {
      const audio = new Float32Array(16 + i)
      audio.fill(0.2)
      audio[0] = 0.2 + (i + 1) / 1000
      worklet.emit({ audio, partial: false })
    }
    worklet.emit({ audio: new Float32Array(8), partial: false })
    await settle()
    api = render()
    expect(api.error).toBeNull()

    const tokens: string[] = []
    for (let i = 0; i < 34; i += 1) {
      const token = `w${String(i + 1).padStart(2, '0')}`
      tokens.push(token)
      for (let spin = 0; spin < 40 && pending.length <= i; spin += 1) await Promise.resolve()
      const resolveFeed = pending[i]
      if (!resolveFeed) throw new Error(`admitted window ${token} was never decoded`)
      resolveFeed({ text: token })
      for (let spin = 0; spin < 40; spin += 1) await Promise.resolve()
    }
    for (let spin = 0; spin < 40; spin += 1) await Promise.resolve()
    expect(pending).toHaveLength(34)

    const drained = vi.fn()
    api.stop(drained)
    expect(drained).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(120)
    await settle()
    api = render()
    expect(drained).toHaveBeenCalledTimes(1)
    const committed = api.lines.filter((line) => line.provisional !== true).map((line) => line.text)
    expect(committed).toEqual(tokens)
    expect(api.error).toBeNull()
  })
})
