/**
 * Task 2a — streaming captions are provisional on every live ASR engine.
 *
 * The hook is driven through the same minimal React host used by listen.compile-once.test.ts. The Web
 * Audio boundary is faked only far enough to deliver real worklet messages; assertions are on useListen's
 * public lines/text output and question callback, never on source text or mock call counts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptLine } from '@shared/ipc'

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
    postMessage: vi.fn()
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

type WorkerMessage = {
  type: string
  text?: string
  speaker?: 'them' | 'you'
  partial?: boolean
  qualityDegraded?: boolean
}
let workers: FakeWorker[] = []

class FakeWorker {
  onmessage: ((event: MessageEvent<WorkerMessage>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  postMessage = vi.fn()

  constructor() {
    workers.push(this)
  }

  emit(message: WorkerMessage): void {
    this.onmessage?.({ data: message } as MessageEvent<WorkerMessage>)
  }

  crash(message: string): void {
    this.onerror?.({ message } as ErrorEvent)
  }

  terminate(): void {}
}

const { useListen } = await import('./listen')
type ListenApi = ReturnType<typeof useListen>
type Engine = 'parakeet' | 'apple' | 'whisper'

const partialText = 'What is the roadmap?'
const fullText = 'What is the roadmap for Europe?'
const laterText = 'Please send the revised plan tomorrow.'
const fixedNow = 1_700_000_000_000

type EngineResponse = { text: string; name?: string; echo?: boolean }
type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }

let engineResponsePromises: Array<Promise<EngineResponse>> = []

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function render(onQuestion: (line: TranscriptLine) => void, engine: Engine): ListenApi {
  host.beginRender()
  return useListen(onQuestion, undefined, undefined, '', undefined, engine, 'fast')
}

async function settlePromises(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

async function startSession(engine: Engine, onQuestion: (line: TranscriptLine) => void): Promise<ListenApi> {
  const api = render(onQuestion, engine)
  await api.start('system', 'fast', engine, 'English')
  await settlePromises()
  if (engine === 'whisper') {
    workers.at(-1)?.emit({ type: 'ready', qualityDegraded: false })
    await settlePromises()
  }
  return api
}

async function emitCaption(engine: Engine, text: string, partial: boolean): Promise<void> {
  const worklet = worklets.at(-1)
  if (!worklet) throw new Error('test worklet was not opened')
  worklet.emit({ audio: new Float32Array([0.2, -0.1, 0.3]), partial })
  await settlePromises()
  if (engine === 'whisper') {
    const worker = workers.at(-1)
    if (!worker) throw new Error('test worker was not opened')
    worker.emit({ type: 'text', text, speaker: 'them', partial })
  }
  await settlePromises()
}

beforeEach(() => {
  host.reset()
  worklets = []
  workers = []
  engineResponsePromises = [
    Promise.resolve({ text: partialText, name: 'Alice' }),
    Promise.resolve({ text: fullText, name: 'Alice' }),
    Promise.resolve({ text: laterText, name: 'Alice' })
  ]
  vi.useFakeTimers()
  vi.setSystemTime(fixedNow)

  const nextEngineResponse = (): Promise<EngineResponse> => {
    const next = engineResponsePromises.shift()
    if (!next) throw new Error('unexpected engine feed')
    return next
  }
  const track = {
    stop: () => {},
    onended: null as (() => void) | null,
    readyState: 'live',
    applyConstraints: async () => {}
  }
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track]
  }

  vi.stubGlobal('window', {
    toto: {
      setListeningState: async (_listening: boolean, _startedAt?: number) => true,
      armAudio: async () => {},
      parakeetStatus: async () => ({ ready: true, addonError: null }),
      parakeetEnsure: async () => ({ ok: true }),
      onParakeetProgress: () => () => {},
      parakeetFeed: nextEngineResponse,
      appleSpeechFeed: nextEngineResponse,
      asrBundled: async () => true,
      speakerEmbed: async () => ({ name: 'Alice' }),
      onMeetingMicCaptureRevoked: () => () => {}
    },
    addEventListener: () => {},
    removeEventListener: () => {}
  })
  vi.stubGlobal('navigator', {
    platform: 'MacIntel',
    onLine: true,
    mediaDevices: {
      getUserMedia: async () => stream,
      getDisplayMedia: async () => stream
    }
  })
  vi.stubGlobal('AudioContext', FakeAudioContext)
  vi.stubGlobal('AudioWorkletNode', FakeAudioWorkletNode)
  vi.stubGlobal('Worker', FakeWorker)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe.each(['parakeet', 'apple', 'whisper'] as const)('%s live caption behavior', (engine) => {
  it('replaces an overlapping partial with the named final, defers its question, and keeps later speech', async () => {
    const onQuestion = vi.fn()
    await startSession(engine, onQuestion)

    await emitCaption(engine, partialText, true)
    let api = render(onQuestion, engine)

    // Date.now is fixed: cleanup must remove the exact "…" placeholder, not this same-timestamp caption.
    expect(api.lines).toHaveLength(1)
    expect(api.lines[0]).toMatchObject({ speaker: 'them', text: partialText, t: fixedNow, provisional: true })
    expect(api.lines[0]?.text).not.toBe('…')
    expect(api.text()).toBe('')
    expect(onQuestion).not.toHaveBeenCalled()

    await emitCaption(engine, fullText, false)
    api = render(onQuestion, engine)

    expect(api.lines).toHaveLength(1)
    expect(api.lines[0]).toMatchObject({ speaker: 'them', text: fullText, name: 'Alice' })
    expect(api.lines[0]?.provisional).toBeUndefined()
    expect(api.text()).toBe(`THEM (Alice): ${fullText}`)
    expect(onQuestion).toHaveBeenCalledTimes(1)
    expect(onQuestion).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: fullText }),
      expect.objectContaining({ kind: 'question' })
    )

    await emitCaption(engine, laterText, false)
    api = render(onQuestion, engine)

    expect(api.lines.map((line) => line.text)).toEqual([fullText, laterText])
    expect(api.text()).toBe(`THEM (Alice): ${fullText}\nTHEM (Alice): ${laterText}`)
    expect(onQuestion).toHaveBeenCalledTimes(1)
  })
})

describe.each(['parakeet', 'apple', 'whisper'] as const)('%s final without words ends its preview', (engine) => {
  it('takes the preview off the screen and keeps its words out of the next line', async () => {
    const onQuestion = vi.fn()
    engineResponsePromises = [
      Promise.resolve({ text: 'thank you for', name: 'Alice' }),
      Promise.resolve({ text: '' }),
      Promise.resolve({ text: laterText, name: 'Alice' })
    ]
    await startSession(engine, onQuestion)
    await emitCaption(engine, 'thank you for', true)
    expect(render(onQuestion, engine).lines.map((line) => line.text)).toEqual(['thank you for'])

    vi.setSystemTime(fixedNow + 1000)
    await emitCaption(engine, '', false)
    expect(render(onQuestion, engine).lines).toEqual([])

    await emitCaption(engine, laterText, false)
    const api = render(onQuestion, engine)
    expect(api.lines.map((line) => line.text)).toEqual([laterText])
    expect(api.text()).toBe(`THEM (Alice): ${laterText}`)
  })
})

describe.each(['parakeet', 'apple'] as const)('%s echo final clears the partial caption', (engine) => {
  it('drops the provisional caption and keeps no empty echo text', async () => {
    const onQuestion = vi.fn()
    engineResponsePromises = [
      Promise.resolve({ text: 'operator words in the partial', name: 'Alice' }),
      Promise.resolve({ text: '', echo: true })
    ]
    await startSession(engine, onQuestion)

    await emitCaption(engine, 'operator words in the partial', true)
    let api = render(onQuestion, engine)
    expect(api.lines).toHaveLength(1)
    expect(api.lines[0]).toMatchObject({
      speaker: 'them',
      text: 'operator words in the partial',
      provisional: true
    })

    // Same-timestamp placeholder cleanup would delete this caption for the wrong reason.
    vi.setSystemTime(fixedNow + 1000)
    await emitCaption(engine, '', false)
    api = render(onQuestion, engine)

    expect(api.lines).toEqual([])
    expect(api.text()).toBe('')
    expect(onQuestion).not.toHaveBeenCalled()
  })

  it('keeps an earlier final line when echo removes only the later partial', async () => {
    const onQuestion = vi.fn()
    const kept = 'Please send the revised plan tomorrow.'
    engineResponsePromises = [
      Promise.resolve({ text: kept, name: 'Alice' }),
      Promise.resolve({ text: 'operator words in the partial', name: 'Alice' }),
      Promise.resolve({ text: '', echo: true })
    ]
    await startSession(engine, onQuestion)

    await emitCaption(engine, kept, false)
    vi.setSystemTime(fixedNow + 1000)
    await emitCaption(engine, 'operator words in the partial', true)
    let api = render(onQuestion, engine)
    expect(api.lines.map((line) => line.text)).toEqual([kept, 'operator words in the partial'])
    expect(api.lines[0]?.provisional).toBeUndefined()
    expect(api.lines[1]?.provisional).toBe(true)

    vi.setSystemTime(fixedNow + 2000)
    await emitCaption(engine, '', false)
    api = render(onQuestion, engine)

    expect(api.lines.map((line) => line.text)).toEqual([kept])
    expect(api.lines[0]?.provisional).toBeUndefined()
    expect(api.text()).toBe(`THEM (Alice): ${kept}`)
  })
})

describe.each(['parakeet', 'apple', 'whisper'] as const)('%s restart ownership', (engine) => {
  it('ignores an old-session settle while the new session owns the placeholder, busy slot, and queue', async () => {
    const onQuestion = vi.fn()
    const oldNative = deferred<EngineResponse>()
    const currentNative = deferred<EngineResponse>()
    const queuedNative = deferred<EngineResponse>()
    engineResponsePromises = [oldNative.promise, currentNative.promise, queuedNative.promise]

    await startSession(engine, onQuestion)
    const oldWorklet = worklets.at(-1)
    const oldWorker = workers.at(-1)
    if (!oldWorklet) throw new Error('old-session worklet was not opened')

    vi.setSystemTime(fixedNow + 1)
    oldWorklet.emit({ audio: new Float32Array([0.1]), partial: false })
    await settlePromises()

    // The app clears the previous meeting's UI before starting the replacement session.
    let api = render(onQuestion, engine)
    api.clear()
    await startSession(engine, onQuestion)
    const currentWorklet = worklets.at(-1)
    const currentWorker = workers.at(-1)
    if (!currentWorklet) throw new Error('new-session worklet was not opened')

    vi.setSystemTime(fixedNow + 10)
    currentWorklet.emit({ audio: new Float32Array([0.2]), partial: false })
    await settlePromises()
    // This second new-session window must remain queued behind the active decode.
    currentWorklet.emit({ audio: new Float32Array([0.3]), partial: false })
    await settlePromises()

    api = render(onQuestion, engine)
    expect(api.lines).toEqual([
      expect.objectContaining({ speaker: 'them', text: '…', t: fixedNow + 10, provisional: true })
    ])

    vi.setSystemTime(fixedNow + 20)
    if (engine === 'whisper') {
      if (!oldWorker) throw new Error('old-session worker was not opened')
      oldWorker.emit({ type: 'text', text: 'Old meeting should be ignored.', speaker: 'them' })
    } else {
      oldNative.resolve({ text: 'Old meeting should be ignored.', name: 'Old speaker' })
    }
    await settlePromises()

    api = render(onQuestion, engine)
    // The timestamp proves the queued window did not start, and the old text never entered this meeting.
    expect(api.lines).toEqual([
      expect.objectContaining({ speaker: 'them', text: '…', t: fixedNow + 10, provisional: true })
    ])
    expect(api.text()).toBe('')
    expect(onQuestion).not.toHaveBeenCalled()

    vi.setSystemTime(fixedNow + 30)
    if (engine === 'whisper') {
      if (!currentWorker) throw new Error('new-session worker was not opened')
      currentWorker.emit({ type: 'text', text: fullText, speaker: 'them' })
    } else {
      currentNative.resolve({ text: fullText, name: 'Alice' })
    }
    await settlePromises()

    api = render(onQuestion, engine)
    expect(api.lines.map((line) => line.text)).toEqual([fullText, '…'])
    expect(api.lines[1]).toMatchObject({ t: fixedNow + 30, provisional: true })

    if (engine === 'whisper') {
      if (!currentWorker) throw new Error('new-session worker was not opened')
      currentWorker.emit({ type: 'text', text: laterText, speaker: 'them' })
    } else {
      queuedNative.resolve({ text: laterText, name: 'Alice' })
    }
    await settlePromises()

    api = render(onQuestion, engine)
    expect(api.lines.map((line) => line.text)).toEqual([fullText, laterText])
    expect(api.text()).toBe(`THEM (Alice): ${fullText}\nTHEM (Alice): ${laterText}`)
    expect(onQuestion).toHaveBeenCalledTimes(1)
  })
})

describe('whisper restart error ownership', () => {
  it('ignores error and crash callbacks from the retired worker while the replacement session is decoding', async () => {
    const onQuestion = vi.fn()
    await startSession('whisper', onQuestion)
    const oldWorklet = worklets.at(-1)
    const oldWorker = workers.at(-1)
    if (!oldWorklet || !oldWorker) throw new Error('old Whisper session did not start')

    oldWorklet.emit({ audio: new Float32Array([0.1]), partial: false })
    await settlePromises()

    let api = render(onQuestion, 'whisper')
    api.clear()
    await startSession('whisper', onQuestion)
    const currentWorklet = worklets.at(-1)
    const currentWorker = workers.at(-1)
    if (!currentWorklet || !currentWorker) throw new Error('replacement Whisper session did not start')

    vi.setSystemTime(fixedNow + 40)
    currentWorklet.emit({ audio: new Float32Array([0.2]), partial: false })
    await settlePromises()
    oldWorker.emit({ type: 'error', speaker: 'them' })
    oldWorker.crash('retired worker crash')
    await settlePromises()

    api = render(onQuestion, 'whisper')
    expect(api.listening).toBe(true)
    expect(api.error).toBeNull()
    expect(api.lines).toEqual([expect.objectContaining({ text: '…', t: fixedNow + 40, provisional: true })])

    currentWorker.emit({ type: 'text', text: laterText, speaker: 'them' })
    await settlePromises()
    api = render(onQuestion, 'whisper')
    expect(api.lines.map((line) => line.text)).toEqual([laterText])
    expect(api.text()).toBe(`THEM (Alice): ${laterText}`)
  })
})

function bufferEngineText(text: string): void {
  engineResponsePromises = Array.from({ length: 6 }, () => Promise.resolve({ text, name: 'Riley' }))
}

describe.each(['parakeet', 'apple', 'whisper'] as const)('%s questions-only trigger', (engine) => {
  it('does not hand an objection to the question callback', async () => {
    const text = 'This is too expensive for us'
    bufferEngineText(text)
    const onQuestion = vi.fn()
    await startSession(engine, onQuestion)
    await emitCaption(engine, text, false)
    render(onQuestion, engine)
    expect(onQuestion).not.toHaveBeenCalled()
  })
})

describe('questions-only trigger boundaries (whisper)', () => {
  it('still hands a complete question to the question callback', async () => {
    const text = 'What is the price for this'
    bufferEngineText(text)
    const onQuestion = vi.fn()
    await startSession('whisper', onQuestion)
    await emitCaption('whisper', text, false)
    render(onQuestion, 'whisper')
    expect(onQuestion).toHaveBeenCalledTimes(1)
    expect(onQuestion).toHaveBeenCalledWith(
      expect.objectContaining({ text }),
      expect.objectContaining({ kind: 'question' })
    )
  })

  it('fires a one-word terminal question and ignores a two-word opener', async () => {
    bufferEngineText('Ready?')
    const onQuestion = vi.fn()
    await startSession('whisper', onQuestion)
    await emitCaption('whisper', 'Ready?', false)
    expect(onQuestion).toHaveBeenCalledTimes(1)
    expect(onQuestion).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: 'Ready?' }),
      expect.objectContaining({ kind: 'question', cue: 'terminal-mark' })
    )

    await emitCaption('whisper', 'what is', false)
    render(onQuestion, 'whisper')
    expect(onQuestion).toHaveBeenCalledTimes(1)
  })

  it('skips an objection in French, Portuguese and Spanish', async () => {
    const texts = ['C’est trop cher pour nous', 'Isso é muito caro para nós', 'Es demasiado caro para nosotros']
    bufferEngineText(texts[0])
    const onQuestion = vi.fn()
    await startSession('whisper', onQuestion)
    for (const text of texts) await emitCaption('whisper', text, false)
    render(onQuestion, 'whisper')
    expect(onQuestion).not.toHaveBeenCalled()
  })

  it('consumes an objection and still answers the following question once', async () => {
    bufferEngineText('This is too expensive for us')
    const onQuestion = vi.fn()
    await startSession('whisper', onQuestion)
    await emitCaption('whisper', 'This is too expensive for us', false)
    await emitCaption('whisper', 'What is the price for this', false)
    render(onQuestion, 'whisper')
    expect(onQuestion).toHaveBeenCalledTimes(1)
    expect(onQuestion).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'What is the price for this' }),
      expect.objectContaining({ kind: 'question' })
    )
  })
})

describe('stale partial already behind its final', () => {
  it('does not decode a partial when that speaker final is already queued', async () => {
    let resolveStatus!: (value: { ready: boolean; addonError: null }) => void
    const feeds: number[] = []
    const toto = window.toto as {
      parakeetStatus: () => Promise<{ ready: boolean; addonError: null }>
      parakeetFeed: (audio: Float32Array) => Promise<{ text: string; name: string }>
    }
    toto.parakeetStatus = () => new Promise((resolve) => void (resolveStatus = resolve))
    toto.parakeetFeed = async (audio: Float32Array) => {
      feeds.push(audio.length)
      return { text: `window-${audio.length}`, name: 'Alice' }
    }
    const api = render(vi.fn(), 'parakeet')
    const started = api.start('system', 'fast', 'parakeet', 'English')
    await started
    await settlePromises()
    const worklet = worklets.at(-1)
    if (!worklet || !resolveStatus) throw new Error('capture did not wait for Parakeet')
    const partial = new Float32Array([0.2, 0.1, 0.2, 0.1])
    const finalAudio = new Float32Array([0.2, 0.1, 0.2, 0.1, 0.3, 0.2, 0.1, 0.4])
    worklet.emit({ audio: partial, partial: true })
    worklet.emit({ audio: finalAudio, partial: false })
    await settlePromises()
    expect(feeds).toEqual([])
    resolveStatus({ ready: true, addonError: null })
    await settlePromises()
    expect(feeds).toEqual([finalAudio.length])
  })
})

describe('window boundary on the live commit path', () => {
  it('drops the repeated word and keeps the later window time', async () => {
    engineResponsePromises = [
      Promise.resolve({ text: 'Please confirm the budget is three', name: 'Alice' }),
      Promise.resolve({ text: 'three point five million euros by friday', name: 'Alice' })
    ]
    const onQuestion = vi.fn()
    await startSession('parakeet', onQuestion)
    await emitCaption('parakeet', '', false)
    await emitCaption('parakeet', '', false)
    const api = render(onQuestion, 'parakeet')
    expect(api.lines.map((line) => line.text)).toEqual([
      'Please confirm the budget is three.',
      'point five million euros by Friday.'
    ])
    expect(api.lines[1]?.t).toBeGreaterThanOrEqual(api.lines[0]?.t ?? 0)
  })
})

describe('whisper echo final clears the partial caption', () => {
  it('drops the them partial when the final only repeats you', async () => {
    const you = 'Please send the revised plan tomorrow.'
    const onQuestion = vi.fn()
    await startSession('whisper', onQuestion)
    const worker = workers.at(-1)
    const worklet = worklets.at(-1)
    if (!worker || !worklet) throw new Error('whisper capture was not opened')

    worklet.emit({ audio: new Float32Array([0.2, -0.1, 0.3]), partial: false })
    await settlePromises()
    worker.emit({ type: 'text', text: you, speaker: 'you', partial: false })
    await settlePromises()

    vi.setSystemTime(fixedNow + 1_000)
    worklet.emit({ audio: new Float32Array([0.2, -0.1, 0.3]), partial: true })
    await settlePromises()
    worker.emit({ type: 'text', text: 'please send the revised', speaker: 'them', partial: true })
    await settlePromises()
    let api = render(onQuestion, 'whisper')
    expect(api.lines.map((line) => line.text)).toEqual([you, 'please send the revised'])

    vi.setSystemTime(fixedNow + 2_000)
    worklet.emit({ audio: new Float32Array([0.2, -0.1, 0.3]), partial: false })
    await settlePromises()
    worker.emit({
      type: 'text',
      text: 'please send the revised plan tomorrow',
      speaker: 'them',
      partial: false
    })
    await settlePromises()
    api = render(onQuestion, 'whisper')
    expect(api.lines.map((line) => line.text)).toEqual([you])
    expect(api.lines[0]?.provisional).toBeUndefined()
    expect(onQuestion).not.toHaveBeenCalled()
  })

  it('drops the them partial when a stitched final is only the you line', async () => {
    const them = 'We should ship the fix today.'
    const you = 'Please send the revised plan tomorrow.'
    const onQuestion = vi.fn()
    await startSession('whisper', onQuestion)
    const worker = workers.at(-1)
    const worklet = worklets.at(-1)
    if (!worker || !worklet) throw new Error('whisper capture was not opened')

    worklet.emit({ audio: new Float32Array([0.2, -0.1, 0.3]), partial: false })
    await settlePromises()
    worker.emit({ type: 'text', text: them, speaker: 'them', partial: false })
    await settlePromises()
    vi.setSystemTime(fixedNow + 1_000)
    worklet.emit({ audio: new Float32Array([0.2, -0.1, 0.3]), partial: false })
    await settlePromises()
    worker.emit({ type: 'text', text: you, speaker: 'you', partial: false })
    await settlePromises()

    vi.setSystemTime(fixedNow + 2_000)
    worklet.emit({ audio: new Float32Array([0.2, -0.1, 0.3]), partial: true })
    await settlePromises()
    worker.emit({
      type: 'text',
      text: 'ship the fix today please send the revised',
      speaker: 'them',
      partial: true
    })
    await settlePromises()
    let api = render(onQuestion, 'whisper')
    expect(api.lines.map((line) => line.text)).toEqual([them, you, 'please send the revised'])

    vi.setSystemTime(fixedNow + 3_000)
    worklet.emit({ audio: new Float32Array([0.2, -0.1, 0.3]), partial: false })
    await settlePromises()
    worker.emit({
      type: 'text',
      text: 'ship the fix today please send the revised plan tomorrow',
      speaker: 'them',
      partial: false
    })
    await settlePromises()
    api = render(onQuestion, 'whisper')
    expect(api.lines.map((line) => line.text)).toEqual([them, you])
    expect(api.lines.some((line) => line.provisional)).toBe(false)
    expect(onQuestion).not.toHaveBeenCalled()
  })
})
