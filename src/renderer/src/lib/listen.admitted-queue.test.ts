/**
 * Admitted speech stays on the transcript.
 *
 * The live queue is useListen's pushAudio/pump path: a capture worklet message is one admitted
 * window, and parakeetFeed is the decode the test holds, rejects, or lets time out. Tokens are
 * synthetic window ids (w01), not speech. The existing trimQueue cases stay in listen.test.ts;
 * this file does not match the source text of that call.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptLine } from '@shared/ipc'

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

type WorkletMessage = { audio: Float32Array; sampleRate?: number; partial?: boolean }
let worklets: FakeAudioWorkletNode[] = []

class FakeAudioWorkletNode {
  port = {
    onmessage: null as ((event: MessageEvent<WorkletMessage>) => void) | null,
    postMessage: (): void => {}
  }

  constructor() {
    worklets.push(this)
  }

  emit(message: WorkletMessage): void {
    this.port.onmessage?.({ data: { sampleRate: 16000, ...message } } as MessageEvent<WorkletMessage>)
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
// listen.ts PARAKEET_FEED_TIMEOUT_MS. One attempt, then one retry, each races this long.
const windowBudgetMs = 5_000

type Decode = { text: string }
type PendingFeed = {
  token: string
  hang: boolean
  settled: boolean
  resolve: (value: Decode) => void
}

const world = {
  feeds: [] as PendingFeed[],
  attempted: [] as string[],
  rejected: new Set<string>(),
  hung: new Set<string>(),
  warnings: [] as string[]
}

function deferred(): { promise: Promise<Decode>; resolve: (value: Decode) => void } {
  let resolve!: (value: Decode) => void
  const promise = new Promise<Decode>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function token(index: number): string {
  return `w${String(index).padStart(2, '0')}`
}

function tokens(from: number, to: number): string[] {
  const out: string[] = []
  for (let index = from; index <= to; index += 1) out.push(token(index))
  return out
}

function samples(index: number): Float32Array {
  const audio = new Float32Array(16)
  audio.fill(0.25)
  audio[0] = index
  return audio
}

function noteAttempt(label: string): void {
  if (label && !world.attempted.includes(label)) world.attempted.push(label)
}

function handleFeed(audio: Float32Array): Promise<Decode> {
  const index = audio.length > 0 ? Math.round(audio[0]) : 0
  const label = Number.isFinite(index) && index > 0 ? token(index) : ''
  noteAttempt(label)
  if (label && world.rejected.has(label)) return Promise.reject(new Error('decode rejected'))
  const gate = deferred()
  world.feeds.push({
    token: label,
    hang: label !== '' && world.hung.has(label),
    settled: false,
    resolve: gate.resolve
  })
  return gate.promise
}

async function flush(): Promise<void> {
  for (let i = 0; i < 30; i += 1) await Promise.resolve()
}

function render(): ListenApi {
  host.beginRender()
  return useListen(() => {}, undefined, undefined, '', undefined, 'parakeet', 'fast')
}

function committed(api: ListenApi): string[] {
  return api
    .getLines()
    .filter((line: TranscriptLine) => !line.provisional)
    .map((line) => line.text)
}

function lostTokens(lines: string[]): string[] {
  return world.attempted.filter((label) => label !== '' && !lines.includes(label))
}

async function startSession(source: 'system' | 'both' = 'system'): Promise<FakeAudioWorkletNode[]> {
  const api = render()
  const startedAt = source === 'both' ? fixedNow : undefined
  await api.start(source, 'fast', 'parakeet', 'English', startedAt)
  await flush()
  const started = render()
  if (worklets.length === 0 || !started.listening) {
    throw new Error(`listen did not open: ${started.error ?? 'silent'} (${worklets.length} worklets)`)
  }
  return [...worklets]
}

function emit(worklet: FakeAudioWorkletNode, index: number, at = fixedNow): void {
  vi.setSystemTime(at)
  worklet.emit({ audio: samples(index), partial: false })
}

function emitRange(worklet: FakeAudioWorkletNode, from: number, to: number): void {
  for (let index = from; index <= to; index += 1) emit(worklet, index)
}

async function drain(): Promise<void> {
  for (let guard = 0; guard < 80; guard += 1) {
    const pending = world.feeds.filter((feed) => !feed.settled && !feed.hang)
    if (pending.length === 0) {
      const before = world.feeds.length
      await flush()
      if (world.feeds.length === before && world.feeds.every((feed) => feed.settled || feed.hang)) return
      continue
    }
    const feed = pending[0]
    feed.settled = true
    feed.resolve({ text: feed.token })
    await flush()
  }
  throw new Error('decode drain did not finish')
}

beforeEach(() => {
  host.reset()
  worklets = []
  world.feeds = []
  world.attempted = []
  world.rejected = new Set()
  world.hung = new Set()
  world.warnings = []
  platform.isWindows = false
  vi.useFakeTimers()
  vi.setSystemTime(fixedNow)
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    world.warnings.push(args.map((part) => String(part)).join(' '))
  })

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
      setListeningState: async () => true,
      armAudio: async () => {},
      parakeetStatus: async () => ({ ready: true, addonError: null }),
      parakeetEnsure: async () => ({ ok: true }),
      onParakeetProgress: () => () => {},
      parakeetFeed: handleFeed,
      appleSpeechFeed: handleFeed,
      asrBundled: async () => true,
      speakerEmbed: async () => ({ name: undefined }),
      onMeetingMicCaptureRevoked: () => () => {},
      meetingMicAdmission: async () => ({ captureId: 'cap-1' }),
      confirmMeetingMicCapture: async () => true,
      releaseMeetingMicCapture: async () => true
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

describe('admitted windows stay on the transcript', () => {
  it('commits a short queue when each decode waits for the test', async () => {
    const [worklet] = await startSession()
    emitRange(worklet, 1, 3)
    await drain()
    const api = render()
    expect(committed(api)).toEqual(tokens(1, 3))
    expect(api.error).toBeNull()
    expect(world.warnings.some((line) => line.includes('backpressure'))).toBe(false)
  })

  it('commits 33 windows, one decoding and 32 waiting', async () => {
    const [worklet] = await startSession()
    emitRange(worklet, 1, 33)
    await drain()
    const api = render()
    expect(committed(api)).toEqual(tokens(1, 33))
    expect(api.error).toBeNull()
  })

  it.each([
    { os: 'macOS', windows: false },
    { os: 'Windows', windows: true }
  ])('commits all 40 admitted windows in order on $os', async ({ windows }) => {
    platform.isWindows = windows
    const [worklet] = await startSession()
    emitRange(worklet, 1, 40)
    await drain()
    const api = render()
    const lines = committed(api)
    const warningText = world.warnings.join('\n')
    const onlyWarned = tokens(1, 40).filter((label) => !lines.includes(label) && warningText.includes(label))
    expect(onlyWarned).toEqual([])
    expect(lines).toEqual(tokens(1, 40))
    expect(api.error).toBeNull()
  })

  it('commits a burst twice the live cap, so raising the cap to 40 is not enough', async () => {
    const [worklet] = await startSession()
    emitRange(worklet, 1, 64)
    await drain()
    expect(committed(render())).toEqual(tokens(1, 64))
  })

  it('commits the 34th admitted window, the first one past the live cap', async () => {
    const [worklet] = await startSession()
    // One window is decoding and 32 fit behind it. The 34th admission is the first that overflows.
    emitRange(worklet, 1, 34)
    await drain()
    expect(committed(render())).toEqual(tokens(1, 34))
  })

  it('shows the newest admitted window while an older decode is still in flight', async () => {
    const [worklet] = await startSession()
    const newestAt = fixedNow + 4_000
    emit(worklet, 1, fixedNow)
    emit(worklet, 2, fixedNow + 1_000)
    emit(worklet, 3, fixedNow + 2_000)
    emit(worklet, 4, newestAt)
    await flush()
    const provisional = render().lines.filter((line) => line.provisional)
    expect(provisional).toEqual([
      expect.objectContaining({
        speaker: 'them',
        text: '…',
        t: newestAt,
        provisional: true
      })
    ])
  })

  it('a rejected decode loses only that window and the harness records its token', async () => {
    world.rejected.add(token(3))
    const [worklet] = await startSession()
    emitRange(worklet, 1, 5)
    await drain()
    const lines = committed(render())
    expect(lines).toEqual([token(1), token(2), token(4), token(5)])
    expect(lostTokens(lines)).toEqual([token(3)])
    expect(world.warnings.filter((line) => line.includes('parakeet window lost'))).toHaveLength(1)
    expect(world.warnings.some((line) => line.includes(token(3)))).toBe(false)
  })

  it('a rejection of the decode in flight still commits the windows waiting behind it', async () => {
    world.rejected.add(token(1))
    const [worklet] = await startSession()
    emitRange(worklet, 1, 4)
    await drain()
    const lines = committed(render())
    expect(lines).toEqual([token(2), token(3), token(4)])
    expect(lostTokens(lines)).toEqual([token(1)])
    expect(world.warnings.filter((line) => line.includes('parakeet window lost'))).toHaveLength(1)
    expect(world.warnings.some((line) => line.includes(token(1)))).toBe(false)
  })

  it('a decode timeout loses only that window on the same path and records its token', async () => {
    world.hung.add(token(2))
    const [worklet] = await startSession()
    emitRange(worklet, 1, 4)
    const first = world.feeds.find((feed) => feed.token === token(1) && !feed.settled)
    if (!first) throw new Error('the first window never reached decode')
    first.settled = true
    first.resolve({ text: token(1) })
    await flush()
    // The hung window is now the one in flight. Each attempt has its own budget, and the retry is the second.
    await vi.advanceTimersByTimeAsync(windowBudgetMs)
    await flush()
    await vi.advanceTimersByTimeAsync(windowBudgetMs)
    await flush()
    await drain()
    const lines = committed(render())
    expect(lines).toEqual([token(1), token(3), token(4)])
    expect(lostTokens(lines)).toEqual([token(2)])
    // The record is which audio the decoder was given. The warning stays generic so a real line is not logged.
    expect(world.warnings.some((line) => line.includes('parakeet feed timed out'))).toBe(true)
    expect(world.warnings.some((line) => line.includes(token(2)))).toBe(false)
  })

  it('does not admit a window whose sample rate is not 16 kHz', async () => {
    const [worklet] = await startSession()
    worklet.emit({ audio: samples(1), partial: false, sampleRate: 8000 })
    emit(worklet, 2)
    await drain()
    expect(committed(render())).toEqual([token(2)])
    expect(world.attempted).toEqual([token(2)])
  })

  it('an empty window does not erase the next admitted window', async () => {
    const [worklet] = await startSession()
    worklet.emit({ audio: new Float32Array(0), partial: false })
    emit(worklet, 1)
    await drain()
    expect(committed(render())).toEqual([token(1)])
  })

  it('keeps every window from both speakers when each side bursts past the cap', async () => {
    const channels = await startSession('both')
    expect(channels).toHaveLength(2)
    const [you, them] = channels
    for (let index = 1; index <= 40; index += 1) emit(index % 2 === 0 ? you : them, index)
    await drain()
    expect(committed(render())).toEqual(tokens(1, 40))
  })

  it('moves the provisional line onto a newer you window while them is still decoding', async () => {
    const channels = await startSession('both')
    expect(channels).toHaveLength(2)
    const [you, them] = channels
    const newestAt = fixedNow + 4_000
    emit(them, 1, fixedNow)
    emit(them, 2, fixedNow + 1_000)
    emit(you, 3, newestAt)
    await flush()
    const provisional = render().lines.filter((line) => line.provisional)
    expect(provisional).toEqual([
      expect.objectContaining({ speaker: 'you', text: '…', t: newestAt, provisional: true })
    ])
  })

  it('stays on the newest window after the in-flight decode commits', async () => {
    const [worklet] = await startSession()
    const newestAt = fixedNow + 4_000
    emit(worklet, 1, fixedNow)
    emit(worklet, 2, fixedNow + 1_000)
    emit(worklet, 3, fixedNow + 2_000)
    emit(worklet, 4, newestAt)
    await flush()
    // Move the clock before the in-flight window settles, so the next dequeue cannot reuse the newest time.
    vi.setSystemTime(fixedNow + 14_000)
    const inflight = world.feeds.find((feed) => feed.token === token(1) && !feed.settled)
    if (!inflight) throw new Error('the first window never reached decode')
    inflight.settled = true
    inflight.resolve({ text: token(1) })
    await flush()
    const provisional = render().lines.filter((line) => line.provisional)
    expect(provisional).toEqual([
      expect.objectContaining({
        speaker: 'them',
        text: '…',
        t: newestAt,
        provisional: true
      })
    ])
    await drain()
    expect(committed(render())).toEqual([token(1), token(2), token(3), token(4)])
  })

  it('stays on the newest you window after the in-flight them decode commits', async () => {
    const channels = await startSession('both')
    expect(channels).toHaveLength(2)
    const [you, them] = channels
    const newestAt = fixedNow + 4_000
    emit(them, 1, fixedNow)
    emit(them, 2, fixedNow + 1_000)
    emit(you, 3, newestAt)
    await flush()
    // Settling them must not pull the on-screen line back off the newer you window.
    vi.setSystemTime(fixedNow + 14_000)
    const inflight = world.feeds.find((feed) => feed.token === token(1) && !feed.settled)
    if (!inflight) throw new Error('the first window never reached decode')
    inflight.settled = true
    inflight.resolve({ text: token(1) })
    await flush()
    const provisional = render().lines.filter((line) => line.provisional)
    expect(provisional).toEqual([
      expect.objectContaining({ speaker: 'you', text: '…', t: newestAt, provisional: true })
    ])
    await drain()
    expect(committed(render())).toEqual([token(1), token(2), token(3)])
  })

  it('a decode timeout keeps the provisional line on the newest admitted window', async () => {
    world.hung.add(token(1))
    const [worklet] = await startSession()
    const newestAt = fixedNow + 4_000
    emit(worklet, 1, fixedNow)
    emit(worklet, 2, fixedNow + 1_000)
    emit(worklet, 3, fixedNow + 2_000)
    emit(worklet, 4, newestAt)
    await flush()
    // Both budgets settle the hung window. The placeholder must stay at the newest admission time.
    vi.setSystemTime(fixedNow + 14_000)
    await vi.advanceTimersByTimeAsync(windowBudgetMs)
    await flush()
    await vi.advanceTimersByTimeAsync(windowBudgetMs)
    await flush()
    const provisional = render().lines.filter((line) => line.provisional)
    expect(provisional).toEqual([
      expect.objectContaining({
        speaker: 'them',
        text: '…',
        t: newestAt,
        provisional: true
      })
    ])
    await drain()
    const lines = committed(render())
    expect(lines).toEqual([token(2), token(3), token(4)])
    expect(lostTokens(lines)).toEqual([token(1)])
    expect(world.warnings.some((line) => line.includes('parakeet feed timed out'))).toBe(true)
    expect(world.warnings.some((line) => line.includes(token(1)))).toBe(false)
  })
})
