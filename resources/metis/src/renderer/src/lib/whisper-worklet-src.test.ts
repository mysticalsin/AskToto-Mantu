import { describe, expect, it, vi } from 'vitest'
import { WHISPER_WORKLET_SRC } from './whisper-worklet-src'

const SR = 16_000

interface Proc {
  process: (inputs: Float32Array[][]) => boolean
  port: { onmessage: ((event: { data: unknown }) => void) | null; postMessage: ReturnType<typeof vi.fn> }
}

function instantiate(): Proc {
  let ctor: (new (options?: unknown) => unknown) | null = null
  class FakeAudioWorkletProcessor {
    port = { onmessage: null as ((event: { data: unknown }) => void) | null, postMessage: vi.fn() }
  }
  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', WHISPER_WORKLET_SRC)(
    FakeAudioWorkletProcessor,
    (_name: string, klass: new (options?: unknown) => unknown) => {
      ctor = klass
    },
    SR
  )
  if (!ctor) throw new Error('worklet did not register')
  return new ctor({ processorOptions: { sourceSampleRate: SR } }) as Proc
}

/** Voiced-looking signal: a tone with a 4 Hz envelope, silent inside each [from, to) gap (seconds). */
function signal(seconds: number, gaps: Array<[number, number]>): Float32Array {
  const out = new Float32Array(Math.round(seconds * SR))
  for (let i = 0; i < out.length; i++) {
    const t = i / SR
    if (gaps.some(([a, b]) => t >= a && t < b)) continue
    out[i] = 0.3 * Math.sin(2 * Math.PI * 220 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * t))
  }
  return out
}

function feed(proc: Proc, pcm: Float32Array): void {
  for (let i = 0; i < pcm.length; i += 128) proc.process([[pcm.subarray(i, Math.min(pcm.length, i + 128))]])
}

function emitted(proc: Proc): Float32Array[] {
  return proc.port.postMessage.mock.calls
    .map(([message]) => message as { audio?: Float32Array; partial?: boolean })
    .filter((message) => message.audio && !message.partial)
    .map((message) => message.audio as Float32Array)
}

describe('live capture worklet hard-cap cut', () => {
  it('cuts the 6 s window inside the quiet gap, not mid-tone', () => {
    const proc = instantiate()
    // Speech spans the 6 s mark; the only quiet stretch is 4.6 s to 4.9 s.
    feed(proc, signal(7, [[4.6, 4.9]]))
    const chunks = emitted(proc)
    expect(chunks.length).toBeGreaterThan(0)
    expect(chunks[0].length).toBeGreaterThanOrEqual(Math.round(4.6 * SR))
    expect(chunks[0].length).toBeLessThanOrEqual(Math.round(4.9 * SR))
  })

  it('keeps the carried remainder for the next window instead of dropping it', () => {
    const proc = instantiate()
    feed(proc, signal(7, [[4.6, 4.9]]))
    proc.port.onmessage?.({ data: 'flush' })
    const total = emitted(proc).reduce((sum, chunk) => sum + chunk.length, 0)
    expect(total).toBe(Math.round(7 * SR))
  })

  it('merges a remainder shorter than 0.5 s into the previous chunk', () => {
    const proc = instantiate()
    // The quietest stretch sits 0.2 s before the cap, so a cut there would leave a sub-0.5 s sliver.
    feed(proc, signal(7, [[5.7, 5.9]]))
    const chunks = emitted(proc)
    expect(chunks[0].length).toBe(6 * SR)
  })
})
