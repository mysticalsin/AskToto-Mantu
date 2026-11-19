import { describe, expect, it, vi } from 'vitest'
import { attachSpeakerEmbeddingHost, type SpeakerEmbeddingHostPort } from './speaker-embedding-host'

class FakePort implements SpeakerEmbeddingHostPort {
  listener: ((event: { data?: unknown } | unknown) => void) | null = null
  readonly postMessage = vi.fn()
  readonly start = vi.fn()
  on(_event: 'message', listener: (event: { data?: unknown } | unknown) => void): void {
    this.listener = listener
  }
  send(data: unknown): void {
    this.listener?.({ data })
  }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve()
}

describe('speaker embedding utility host', () => {
  it('loads and constructs sherpa lazily in the child and preserves the non-external-buffer flag', async () => {
    const port = new FakePort()
    const compute = vi.fn(() => Float32Array.from({ length: 512 }, (_, i) => i / 512))
    const acceptWaveform = vi.fn()
    const extractor = { createStream: vi.fn(() => ({ acceptWaveform })), compute }
    const SpeakerEmbeddingExtractor = vi.fn(
      class {
        createStream = extractor.createStream
        compute = extractor.compute
      }
    )
    const loadSherpa = vi.fn(() => ({ SpeakerEmbeddingExtractor }))
    attachSpeakerEmbeddingHost(port, { loadSherpa })

    expect(loadSherpa).not.toHaveBeenCalled()
    port.send({ type: 'embed', id: 'g1:r1', model: '/model.onnx', pcm: Float32Array.from([0.2]).buffer })
    await flush()

    expect(SpeakerEmbeddingExtractor).toHaveBeenCalledWith({ model: '/model.onnx', numThreads: 1, provider: 'cpu' })
    expect(acceptWaveform).toHaveBeenCalledWith({ samples: expect.any(Float32Array), sampleRate: 16_000 })
    expect(compute).toHaveBeenCalledWith(expect.anything(), false)
    const response = port.postMessage.mock.calls[0][0] as { embedding: ArrayBuffer }
    expect(Array.from(new Float32Array(response.embedding))).toHaveLength(512)
  })

  it.each([
    ['wrong dimension', new Float32Array(511)],
    ['non-finite output', Float32Array.from({ length: 512 }, (_, i) => (i === 9 ? Number.NaN : 0))]
  ])('rejects %s instead of returning a corrupt successful embedding', async (_label, output) => {
    const port = new FakePort()
    attachSpeakerEmbeddingHost(port, {
      loadSherpa: () => ({
        SpeakerEmbeddingExtractor: class {
          createStream() {
            return { acceptWaveform() {} }
          }
          compute() {
            return output
          }
        }
      }),
      logError: vi.fn()
    })
    port.send({ type: 'embed', id: 'g1:r1', model: '/model.onnx', pcm: new Float32Array(1).buffer })
    await flush()
    expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', id: 'g1:r1' }))
  })

  it('rejects malformed PCM before loading the native runtime', async () => {
    const port = new FakePort()
    const loadSherpa = vi.fn()
    attachSpeakerEmbeddingHost(port, { loadSherpa, logError: vi.fn() })
    port.send({ type: 'embed', id: 'bad', model: '/model.onnx', pcm: Float32Array.from([Number.NaN]).buffer })
    await flush()
    expect(loadSherpa).not.toHaveBeenCalled()
    expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', id: 'bad' }))
  })

  it('serializes native compute and reports malformed/non-finite PCM as errors', async () => {
    const port = new FakePort()
    const order: number[] = []
    let release!: () => void
    const first = new Promise<void>((resolve) => {
      release = resolve
    })
    let call = 0
    attachSpeakerEmbeddingHost(port, {
      loadSherpa: () => ({
        SpeakerEmbeddingExtractor: class {
          createStream() {
            return { acceptWaveform() {} }
          }
          async compute(_stream: unknown, external: boolean) {
            expect(external).toBe(false)
            const n = ++call
            order.push(n)
            if (n === 1) await first
            return new Float32Array(512)
          }
        }
      }),
      logError: vi.fn()
    })
    port.send({ type: 'embed', id: 'one', model: '/model.onnx', pcm: new Float32Array(1).buffer })
    port.send({ type: 'embed', id: 'two', model: '/model.onnx', pcm: new Float32Array(1).buffer })
    await flush()
    expect(order).toEqual([1])
    release()
    await flush()
    expect(order).toEqual([1, 2])

    port.send({ type: 'embed', id: 'bad', model: '/model.onnx', pcm: Float32Array.from([Number.NaN]).buffer })
    await flush()
    expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', id: 'bad' }))
  })
})

interface FakeSegment {
  start: number
  end: number
  speaker: number
}

/** Fake sherpa with a diarizer returning fixed segments. `received` records the sample count of every
 *  waveform the embedding extractor is fed, so tests can see which audio reached it. */
function fakeDiarizingSherpa(segments: FakeSegment[], sampleRate = 16_000) {
  const received: number[] = []
  const diarizerConfigs: unknown[] = []
  const built = { extractors: 0 }
  const sherpa = {
    SpeakerEmbeddingExtractor: class {
      constructor() {
        built.extractors++
      }
      createStream() {
        return { acceptWaveform: (w: { samples: Float32Array }) => received.push(w.samples.length) }
      }
      compute() {
        return Float32Array.from({ length: 512 }, (_, i) => (i % 7) / 7)
      }
    },
    OfflineSpeakerDiarization: class {
      sampleRate = sampleRate
      constructor(config: unknown) {
        diarizerConfigs.push(config)
      }
      process() {
        return segments
      }
    }
  }
  return { sherpa, received, diarizerConfigs, built }
}

const SEG = '/segmentation.onnx'
const seconds = (s: number): ArrayBuffer => new Float32Array(Math.round(s * 16_000)).buffer

describe('speaker embedding host diarize', () => {
  it('returns turns renumbered by first appearance with one embedding per local speaker', async () => {
    const port = new FakePort()
    const { sherpa, diarizerConfigs } = fakeDiarizingSherpa([
      { start: 0, end: 2, speaker: 1 },
      { start: 2, end: 5, speaker: 0 }
    ])
    attachSpeakerEmbeddingHost(port, { loadSherpa: () => sherpa })
    port.send({ type: 'diarize', id: 'd1', model: '/model.onnx', segmentation: SEG, pcm: seconds(5) })
    await flush()

    const response = port.postMessage.mock.calls[0][0] as {
      type: string
      turns: unknown[]
      speakers: Array<{ local: number; speechMs: number; embedding: ArrayBuffer }>
    }
    expect(response.type).toBe('result')
    expect(response.turns).toEqual([
      { start: 0, end: 2, local: 0 },
      { start: 2, end: 5, local: 1 }
    ])
    expect(response.speakers.map((s) => [s.local, s.speechMs])).toEqual([
      [0, 2000],
      [1, 3000]
    ])
    expect(response.speakers.map((s) => new Float32Array(s.embedding).length)).toEqual([512, 512])
    expect(diarizerConfigs[0]).toMatchObject({
      segmentation: { pyannote: { model: SEG }, numThreads: 1 },
      embedding: { model: '/model.onnx', numThreads: 1 }
    })
  })

  it('gives a speaker under 0.8 s of speech a null embedding but keeps its speech time', async () => {
    const port = new FakePort()
    const { sherpa } = fakeDiarizingSherpa([
      { start: 0, end: 3, speaker: 0 },
      { start: 3, end: 3.5, speaker: 1 }
    ])
    attachSpeakerEmbeddingHost(port, { loadSherpa: () => sherpa })
    port.send({ type: 'diarize', id: 'd1', model: '/model.onnx', segmentation: SEG, pcm: seconds(4) })
    await flush()
    const response = port.postMessage.mock.calls[0][0] as {
      speakers?: Array<{ local: number; speechMs: number; embedding: ArrayBuffer | null }>
    }
    expect(response.speakers?.[1]).toMatchObject({ local: 1, speechMs: 500, embedding: null })
    expect(response.speakers?.[0]?.embedding).toBeInstanceOf(ArrayBuffer)
  })

  it('feeds the extractor only audio with the overlap removed', async () => {
    const port = new FakePort()
    const { sherpa, received } = fakeDiarizingSherpa([
      { start: 0, end: 3, speaker: 0 },
      { start: 2, end: 5, speaker: 1 }
    ])
    attachSpeakerEmbeddingHost(port, { loadSherpa: () => sherpa })
    port.send({ type: 'diarize', id: 'd1', model: '/model.onnx', segmentation: SEG, pcm: seconds(6) })
    await flush()
    expect(received).toEqual([2 * 16_000, 2 * 16_000])
  })

  it('answers zero turns with empty results', async () => {
    const port = new FakePort()
    attachSpeakerEmbeddingHost(port, { loadSherpa: () => fakeDiarizingSherpa([]).sherpa })
    port.send({ type: 'diarize', id: 'd1', model: '/model.onnx', segmentation: SEG, pcm: seconds(2) })
    await flush()
    expect(port.postMessage).toHaveBeenCalledWith({ type: 'result', id: 'd1', turns: [], speakers: [] })
  })

  it('drops local speakers beyond the cap', async () => {
    const port = new FakePort()
    const { sherpa } = fakeDiarizingSherpa([
      { start: 0, end: 2, speaker: 0 },
      { start: 2, end: 4, speaker: 1 },
      { start: 4, end: 6, speaker: 2 },
      { start: 6, end: 8, speaker: 3 }
    ])
    attachSpeakerEmbeddingHost(port, { loadSherpa: () => sherpa })
    port.send({ type: 'diarize', id: 'd1', model: '/model.onnx', segmentation: SEG, pcm: seconds(8) })
    await flush()
    const response = port.postMessage.mock.calls[0][0] as { turns: Array<{ local: number }>; speakers: unknown[] }
    expect(response.speakers).toHaveLength(3)
    expect(Math.max(...response.turns.map((t) => t.local))).toBe(2)
  })

  it('cuts a dropped fourth voice out of the audio of the kept voices', async () => {
    const port = new FakePort()
    const { sherpa, received } = fakeDiarizingSherpa([
      { start: 0, end: 3, speaker: 0 },
      { start: 3, end: 5, speaker: 1 },
      { start: 5, end: 7, speaker: 2 },
      { start: 6, end: 7.5, speaker: 3 }
    ])
    attachSpeakerEmbeddingHost(port, { loadSherpa: () => sherpa })
    port.send({ type: 'diarize', id: 'd1', model: '/model.onnx', segmentation: SEG, pcm: seconds(8) })
    await flush()
    // The third voice spoke 2 s but shared 1 s with the dropped fourth voice, so only 1 s of it is clean.
    expect(received).toEqual([3 * 16_000, 2 * 16_000, 1 * 16_000])
  })

  it.each([
    ['unaligned PCM', { pcm: new ArrayBuffer(7) }],
    ['PCM over 30 s', { pcm: new Float32Array(16_000 * 30 + 1).buffer }],
    ['a non-finite sample', { pcm: Float32Array.from([Number.NaN]).buffer }],
    ['a missing segmentation path', { segmentation: undefined }]
  ])('answers an error for %s', async (_label, patch) => {
    const port = new FakePort()
    attachSpeakerEmbeddingHost(port, { loadSherpa: () => fakeDiarizingSherpa([]).sherpa, logError: vi.fn() })
    port.send({ type: 'diarize', id: 'bad', model: '/model.onnx', segmentation: SEG, pcm: seconds(1), ...patch })
    await flush()
    expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', id: 'bad' }))
  })

  it('refuses a diarizer that is not 16 kHz', async () => {
    const port = new FakePort()
    attachSpeakerEmbeddingHost(port, {
      loadSherpa: () => fakeDiarizingSherpa([{ start: 0, end: 1, speaker: 0 }], 8_000).sherpa,
      logError: vi.fn()
    })
    port.send({ type: 'diarize', id: 'sr', model: '/model.onnx', segmentation: SEG, pcm: seconds(2) })
    await flush()
    expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', id: 'sr' }))
  })

  it('refuses a changed segmentation model while active', async () => {
    const port = new FakePort()
    attachSpeakerEmbeddingHost(port, {
      loadSherpa: () => fakeDiarizingSherpa([{ start: 0, end: 1, speaker: 0 }]).sherpa,
      logError: vi.fn()
    })
    port.send({ type: 'diarize', id: 'a', model: '/model.onnx', segmentation: SEG, pcm: seconds(2) })
    port.send({ type: 'diarize', id: 'b', model: '/model.onnx', segmentation: '/other.onnx', pcm: seconds(2) })
    await flush()
    expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'result', id: 'a' }))
    expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', id: 'b' }))
  })

  it('still serves embed after a diarize request through the shared extractor', async () => {
    const port = new FakePort()
    const { sherpa, built } = fakeDiarizingSherpa([{ start: 0, end: 2, speaker: 0 }])
    attachSpeakerEmbeddingHost(port, { loadSherpa: () => sherpa })
    port.send({ type: 'diarize', id: 'd1', model: '/model.onnx', segmentation: SEG, pcm: seconds(3) })
    port.send({ type: 'embed', id: 'e1', model: '/model.onnx', pcm: seconds(1) })
    await flush()
    expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'result', id: 'd1' }))
    const embed = port.postMessage.mock.calls.map((c) => c[0]).find((m) => m.id === 'e1') as {
      type: string
      embedding: ArrayBuffer
    }
    expect(embed.type).toBe('result')
    expect(new Float32Array(embed.embedding)).toHaveLength(512)
    expect(built.extractors).toBe(1)
  })
})
