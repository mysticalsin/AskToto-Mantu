import { describe, expect, it } from 'vitest'
import { ImportChunker, StreamResampler, mixToMono, pcmToMono, splitAtPauses } from './import-stream-decode'

function tone(hz: number, rate: number, seconds: number, amplitude = 0.5): Float32Array {
  const out = new Float32Array(Math.round(rate * seconds))
  for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / rate)
  return out
}

function concat(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

function zeroCrossingHz(samples: Float32Array, rate: number): number {
  let crossings = 0
  for (let i = 1; i < samples.length; i++) if (samples[i - 1] < 0 && samples[i] >= 0) crossings++
  return (crossings * rate) / samples.length
}

describe('StreamResampler', () => {
  // MEETINGS-AC-29
  it('gives the same 16 kHz output whether 48 kHz audio arrives at once or in uneven pieces', () => {
    const input = tone(440, 48_000, 1)
    const whole = new StreamResampler(48_000, 16_000)
    const oneShot = concat([whole.push(input), whole.flush()])
    const pieces = new StreamResampler(48_000, 16_000)
    const parts: Float32Array[] = []
    for (const [from, to] of [
      [0, 1],
      [1, 997],
      [997, 20_000],
      [20_000, 20_001],
      [20_001, 48_000]
    ]) {
      parts.push(pieces.push(input.subarray(from, to)))
    }
    parts.push(pieces.flush())
    const streamed = concat(parts)
    expect(streamed.length).toBe(16_000)
    expect(oneShot.length).toBe(16_000)
    let maxDiff = 0
    for (let i = 0; i < streamed.length; i++) maxDiff = Math.max(maxDiff, Math.abs(streamed[i] - oneShot[i]))
    expect(maxDiff).toBeLessThan(1e-6)
  })

  it('keeps a 1 kHz tone at 1 kHz and its level, from 44.1 kHz', () => {
    const r = new StreamResampler(44_100, 16_000)
    const out = concat([r.push(tone(1000, 44_100, 2)), r.flush()])
    expect(out.length).toBe(32_000)
    const middle = out.subarray(4_000, 28_000)
    expect(zeroCrossingHz(middle, 16_000)).toBeCloseTo(1000, -1)
    const peak = middle.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
    expect(peak).toBeGreaterThan(0.48)
    expect(peak).toBeLessThan(0.52)
  })

  it('removes a tone above the 16 kHz Nyquist instead of folding it back', () => {
    const r = new StreamResampler(48_000, 16_000)
    const out = concat([r.push(tone(12_000, 48_000, 1)), r.flush()])
    const rms = Math.sqrt(out.subarray(1_000, 15_000).reduce((s, v) => s + v * v, 0) / 14_000)
    expect(rms).toBeLessThan(0.01)
  })
})

describe('ImportChunker', () => {
  // MEETINGS-AC-29
  it('sends 12 s chunks of 16 kHz mono and skips chunks below the resume point', async () => {
    const sent: Array<[number, number]> = []
    const chunker = new ImportChunker({
      outRate: 16_000,
      chunkLength: 12 * 16_000,
      skipThrough: 1,
      submit: async (seq, samples) => {
        sent.push([seq, samples.length])
      }
    })
    const left = tone(300, 48_000, 30)
    const right = tone(300, 48_000, 30, 0.25)
    for (let at = 0; at < left.length; at += 48_000 * 5) {
      await chunker.push(mixToMono([left.subarray(at, at + 48_000 * 5), right.subarray(at, at + 48_000 * 5)]), 48_000)
    }
    expect(await chunker.finish()).toBe(3)
    expect(sent).toEqual([
      [1, 192_000],
      [2, 96_000]
    ])
  })

  it('still sends one chunk for an empty recording', async () => {
    const sent: number[] = []
    const chunker = new ImportChunker({
      outRate: 16_000,
      chunkLength: 100,
      skipThrough: 0,
      submit: async (seq) => void sent.push(seq)
    })
    expect(await chunker.finish()).toBe(1)
    expect(sent).toEqual([0])
  })
})

describe('a sentence is never cut between two import chunks', () => {
  const RATE = 16_000
  // 30 s of silence with three sentences; the second and third cross the 12 s and 24 s marks.
  const spoken: Array<[number, number]> = [
    [2, 7],
    [10, 14],
    [21, 26]
  ]
  const recording = new Float32Array(30 * RATE)
  for (const [from, to] of spoken) recording.set(tone(300, RATE, to - from, 0.2), from * RATE)
  const holds = (parts: Array<[number, number]>) =>
    spoken.every(([from, to]) => parts.some(([start, end]) => start <= from * RATE && end >= to * RATE))

  it('cuts at a pause, so every sentence reaches the recognizer whole', async () => {
    const parts: Array<[number, number]> = []
    let at = 0
    const chunker = new ImportChunker({
      outRate: RATE,
      chunkLength: 12 * RATE,
      skipThrough: 0,
      submit: async (_seq, samples) => {
        parts.push([at, at + samples.length])
        at += samples.length
      }
    })
    for (let from = 0; from < recording.length; from += RATE * 5) {
      await chunker.push(recording.slice(from, from + RATE * 5), RATE)
    }
    await chunker.finish()
    expect(at).toBe(recording.length)
    expect(Math.max(...parts.map(([start, end]) => end - start))).toBeLessThanOrEqual(12 * RATE)
    expect(holds(parts)).toBe(true)
    // The whole-file decoder cuts at the same places, so a resume lines up with either one.
    expect(splitAtPauses(recording, 12 * RATE)).toEqual(parts)
  })
})

describe('a quiet recording is cut in its pause too', () => {
  it('does not take faint speech for a pause', () => {
    const RATE = 16_000
    // Faint speech (under the live emit floor, above main's silence gate) with one real pause at 9.0 to 9.6 s.
    const faint = tone(220, RATE, 12, 0.005)
    faint.fill(0, 9 * RATE, 9.6 * RATE)
    const [[, end]] = splitAtPauses(faint, 12 * RATE)
    expect(end).toBeGreaterThanOrEqual(9 * RATE)
    expect(end).toBeLessThanOrEqual(9.6 * RATE)
  })
})

describe('pcmToMono', () => {
  it('reads 16-bit stereo, 24-bit mono and 8-bit unsigned WAV samples', () => {
    expect(Array.from(pcmToMono(new Uint8Array([0x00, 0x40, 0x00, 0xc0]), 's16', 2))).toEqual([0])
    expect(Array.from(pcmToMono(new Uint8Array([0x00, 0x40, 0x00, 0x40]), 's16', 2))).toEqual([0.5])
    expect(pcmToMono(new Uint8Array([0x00, 0x00, 0xc0]), 's24', 1)[0]).toBeCloseTo(-0.5, 6)
    expect(Array.from(pcmToMono(new Uint8Array([128, 192]), 'u8', 1))).toEqual([0, 0.5])
  })
})
