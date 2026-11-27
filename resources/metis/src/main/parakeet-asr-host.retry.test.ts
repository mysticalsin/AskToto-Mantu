import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { attachParakeetHost, parakeetThreadCount, type ParakeetHostPort } from './parakeet-asr-host'

class FakePort extends EventEmitter implements ParakeetHostPort {
  readonly sent: Array<Record<string, unknown>> = []
  postMessage(message: Record<string, unknown>): void {
    this.sent.push(message)
  }
  start(): void {}
}

const files = {
  encoder: '/models/encoder.int8.onnx',
  decoder: '/models/decoder.int8.onnx',
  joiner: '/models/joiner.int8.onnx',
  tokens: '/models/tokens.txt'
}

async function waitForCount(port: FakePort, count: number): Promise<void> {
  for (let i = 0; i < 50 && port.sent.length < count; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

function host(results: string[]): { port: FakePort; decodedLengths: number[]; config: () => unknown } {
  const port = new FakePort()
  const decodedLengths: number[] = []
  let config: unknown
  class Recognizer {
    constructor(cfg: unknown) {
      config = cfg
    }
    createStream() {
      const stream: { samples: Float32Array; acceptWaveform: (input: { samples: Float32Array }) => void } = {
        samples: new Float32Array(),
        acceptWaveform: ({ samples }) => {
          stream.samples = samples
        }
      }
      return stream
    }
    async decodeAsync(stream: { samples: Float32Array }) {
      decodedLengths.push(stream.samples.length)
    }
    getResult() {
      return { text: results[Math.min(decodedLengths.length, results.length) - 1] }
    }
  }
  attachParakeetHost(port, { loadSherpa: () => ({ OfflineRecognizer: Recognizer }), logError: vi.fn() })
  return { port, decodedLengths, config: () => config }
}

const speech = (seconds: number, level = 0.2): ArrayBuffer => new Float32Array(Math.round(16_000 * seconds)).fill(level).buffer

describe('parakeet empty-decode retry', () => {
  it('retries once with 0.6 s of trailing zero padding when an audible chunk decodes empty', async () => {
    const { port, decodedLengths } = host(['', 'hello there'])
    port.emit('message', { data: { type: 'transcribe', id: 'a', files, pcm: speech(2) } })
    await waitForCount(port, 1)
    expect(decodedLengths).toEqual([32_000 + 8_000, 32_000 + 9_600])
    expect(port.sent[0]).toEqual({ type: 'result', id: 'a', text: 'hello there' })
  })

  it('drops a quiet lead-in before the finished decode', async () => {
    const { port, decodedLengths } = host(['heard'])
    const quiet = new Float32Array(Math.round(16_000 * 0.5))
    const tone = new Float32Array(Math.round(16_000)).fill(0.2)
    const pcm = new Float32Array(quiet.length + tone.length)
    pcm.set(tone, quiet.length)
    port.emit('message', { data: { type: 'transcribe', id: 'lead', files, pcm: pcm.buffer } })
    await waitForCount(port, 1)
    const lead = Math.round(16_000 * 0.08)
    const kept = pcm.length - (quiet.length - lead)
    expect(decodedLengths).toEqual([kept + Math.round(16_000 * 0.5)])
    expect(port.sent[0]).toEqual({ type: 'result', id: 'lead', text: 'heard' })
  })

  it('decodes a live preview once, without padding or a retry', async () => {
    const { port, decodedLengths } = host(['', 'should not run'])
    port.emit('message', { data: { type: 'transcribe', id: 'p', files, pcm: speech(0.64), preview: true } })
    await waitForCount(port, 1)
    expect(decodedLengths).toEqual([Math.round(16_000 * 0.64)])
    expect(port.sent[0]).toEqual({ type: 'result', id: 'p', text: '' })
  })

  it('never loops: a second empty decode ends the attempt', async () => {
    const { port, decodedLengths } = host(['', '', 'never reached'])
    port.emit('message', { data: { type: 'transcribe', id: 'a', files, pcm: speech(2) } })
    await waitForCount(port, 1)
    expect(decodedLengths).toHaveLength(2)
    expect(port.sent[0]).toEqual({ type: 'result', id: 'a', text: '' })
  })

  it('does not retry a silent chunk or a chunk that already decoded text', async () => {
    const quiet = host([''])
    quiet.port.emit('message', { data: { type: 'transcribe', id: 'q', files, pcm: speech(2, 0) } })
    await waitForCount(quiet.port, 1)
    expect(quiet.decodedLengths).toHaveLength(1)

    const loud = host(['fine'])
    loud.port.emit('message', { data: { type: 'transcribe', id: 'l', files, pcm: speech(2) } })
    await waitForCount(loud.port, 1)
    expect(loud.decodedLengths).toHaveLength(1)
  })
})

describe('parakeet trailing context pad', () => {
  it('appends 0.5 s of trailing silence to every window and never pads the head', async () => {
    const seen: Float32Array[] = []
    const port = new FakePort()
    class Recognizer {
      createStream() {
        const stream: { samples: Float32Array; acceptWaveform: (input: { samples: Float32Array }) => void } = {
          samples: new Float32Array(),
          acceptWaveform: ({ samples }) => {
            stream.samples = samples
            seen.push(samples)
          }
        }
        return stream
      }
      async decodeAsync() {}
      getResult() {
        return { text: 'hello there' }
      }
    }
    attachParakeetHost(port, { loadSherpa: () => ({ OfflineRecognizer: Recognizer }), logError: vi.fn() })
    port.emit('message', { data: { type: 'transcribe', id: 'a', files, pcm: speech(2) } })
    await waitForCount(port, 1)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toHaveLength(32_000 + 8_000)
    expect(seen[0][0]).toBeCloseTo(0.2, 5) // first sample is still speech: no head padding
    expect(seen[0][32_000 - 1]).toBeCloseTo(0.2, 5)
    expect(seen[0].subarray(32_000).every((v) => v === 0)).toBe(true)
  })
})

describe('parakeet thread count', () => {
  it('is min(4, max(1, floor(0.75 * cpus)))', () => {
    expect([1, 2, 3, 4, 6, 8, 16].map(parakeetThreadCount)).toEqual([1, 1, 2, 3, 4, 4, 4])
  })

  it('feeds the recognizer config', async () => {
    const h = host(['x'])
    h.port.emit('message', { data: { type: 'warmup', id: 'w', files } })
    await waitForCount(h.port, 1)
    const cfg = h.config() as { modelConfig: { numThreads: number } }
    expect(cfg.modelConfig.numThreads).toBeGreaterThanOrEqual(1)
    expect(cfg.modelConfig.numThreads).toBeLessThanOrEqual(4)
  })
})

describe('parakeet faint-audio hallucination filter', () => {
  it('drops a stock silence phrase decoded from faint audio but keeps it for normal-level audio', async () => {
    const faint = host(['Thank you.'])
    faint.port.emit('message', { data: { type: 'transcribe', id: 'f', files, pcm: speech(2, 0.004) } })
    await waitForCount(faint.port, 1)
    expect(faint.port.sent[0]).toEqual({ type: 'result', id: 'f', text: '' })

    const normal = host(['Thank you.'])
    normal.port.emit('message', { data: { type: 'transcribe', id: 'n', files, pcm: speech(2, 0.2) } })
    await waitForCount(normal.port, 1)
    expect(normal.port.sent[0]).toEqual({ type: 'result', id: 'n', text: 'Thank you.' })
  })
})
