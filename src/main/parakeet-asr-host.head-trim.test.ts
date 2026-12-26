import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { attachParakeetHost, type ParakeetHostPort } from './parakeet-asr-host'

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
const SR = 16_000
const TAIL = 8_000
const at = (seconds: number): number => Math.round(seconds * SR)
const speech = (seconds: number, level = 0.2): ArrayBuffer => new Float32Array(Math.round(SR * seconds)).fill(level).buffer

/** A recognizer that hears nothing unless the decode input is one of the listed lengths. */
function host(hearsAtLength: Record<number, string>) {
  const port = new FakePort()
  const lengths: number[] = []
  const heads: number[] = []
  class Recognizer {
    createStream() {
      const stream: { samples: Float32Array; acceptWaveform: (input: { samples: Float32Array }) => void } = {
        samples: new Float32Array(),
        acceptWaveform: ({ samples }) => {
          stream.samples = samples
          lengths.push(samples.length)
          heads.push(samples[0])
        }
      }
      return stream
    }
    async decodeAsync() {}
    getResult() {
      return { text: hearsAtLength[lengths[lengths.length - 1]] ?? '' }
    }
  }
  attachParakeetHost(port, { loadSherpa: () => ({ OfflineRecognizer: Recognizer }), logError: vi.fn() })
  return { port, lengths, heads }
}

async function run(h: ReturnType<typeof host>, pcm: ArrayBuffer): Promise<Record<string, unknown>> {
  h.port.emit('message', { data: { type: 'transcribe', id: 'a', files, pcm } })
  for (let i = 0; i < 100 && h.port.sent.length < 1; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  return h.port.sent[0]
}

describe('parakeet head-trim recovery', () => {
  it('re-decodes an audible long window that stays empty with its first 0.1 s, 0.2 s, ... removed, and stops at the first text', async () => {
    const window = 3 * SR
    // Empty for the plain decode and the padded retry, then speech once 0.2 s is trimmed.
    const h = host({ [window - at(0.2) + TAIL]: 'wildlife particularly on savannah' })
    const result = await run(h, speech(3))
    expect(h.lengths).toEqual([window + TAIL, window + at(0.6), window - at(0.1) + TAIL, window - at(0.2) + TAIL])
    expect(result).toEqual({ type: 'result', id: 'a', text: 'wildlife particularly on savannah' })
  })

  it('gives up after four trims and reports silence', async () => {
    const h = host({})
    const result = await run(h, speech(3))
    expect(h.lengths).toHaveLength(2 + 4)
    expect(result).toEqual({ type: 'result', id: 'a', text: '' })
  })

  it('never trims a short window, a faint one, or one that already decoded text', async () => {
    const short = host({})
    await run(short, speech(2))
    expect(short.lengths).toHaveLength(2)

    const faint = host({})
    await run(faint, speech(3, 0.004))
    expect(faint.lengths).toHaveLength(1)

    const fine = host({ [3 * SR + TAIL]: 'already fine' })
    await run(fine, speech(3))
    expect(fine.lengths).toHaveLength(1)
  })
})
