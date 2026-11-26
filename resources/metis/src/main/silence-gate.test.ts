import { describe, expect, it } from 'vitest'
import { chunkRms, isSilentChunk, SILENCE_RMS_THRESHOLD } from './silence-gate'

function tone(length: number, amplitude: number): Float32Array {
  const out = new Float32Array(length)
  for (let i = 0; i < length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * 440 * i) / 16_000)
  return out
}

describe('silence gate', () => {
  it('treats an all-zero chunk as silent with an RMS of zero', () => {
    const chunk = new Float32Array(16_000)
    expect(chunkRms(chunk)).toBe(0)
    expect(isSilentChunk(chunk)).toBe(true)
  })

  it('treats a chunk of faint room noise below the threshold as silent', () => {
    expect(isSilentChunk(tone(16_000, SILENCE_RMS_THRESHOLD))).toBe(true)
  })

  it('does not treat a speech-level signal as silent', () => {
    const chunk = tone(16_000, 0.2)
    expect(chunkRms(chunk)).toBeCloseTo(0.2 / Math.SQRT2, 3)
    expect(isSilentChunk(chunk)).toBe(false)
  })

  it('keeps a chunk that is mostly quiet but holds a short loud burst', () => {
    const chunk = new Float32Array(16_000)
    chunk.set(tone(4_000, 0.5), 6_000)
    expect(isSilentChunk(chunk)).toBe(false)
  })

  it('keeps a quiet half-second of speech inside a long run of digital silence', () => {
    const chunk = new Float32Array(16_000 * 12)
    chunk.set(tone(8_000, 0.005), 40_000)
    expect(isSilentChunk(chunk)).toBe(false)
  })

  it('treats a long slab of low noise below the threshold everywhere as silent', () => {
    expect(isSilentChunk(tone(16_000 * 12, SILENCE_RMS_THRESHOLD))).toBe(true)
  })

  it('treats an empty chunk as silent', () => {
    expect(chunkRms(new Float32Array(0))).toBe(0)
    expect(isSilentChunk(new Float32Array(0))).toBe(true)
  })

  it('honours an explicit threshold', () => {
    const chunk = tone(16_000, 0.01)
    expect(isSilentChunk(chunk, 0.05)).toBe(true)
    expect(isSilentChunk(chunk, 0.001)).toBe(false)
  })
})
