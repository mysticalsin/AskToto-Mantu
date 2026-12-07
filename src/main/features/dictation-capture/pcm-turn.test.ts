import { describe, expect, it } from 'vitest'
import { PcmTurnBuffer, MIN_SPEECH_MS } from './pcm-turn'

const frame = (n: number, v = 0.1): Float32Array => new Float32Array(n).fill(v)

describe('PcmTurnBuffer', () => {
  it('collects contiguous frames and seals them into one buffer in order', () => {
    const buf = new PcmTurnBuffer(16_000 * 15)
    expect(buf.push(0, frame(2048, 0.1))).toBe('ok')
    expect(buf.push(1, frame(2048, 0.2))).toBe('ok')
    const sealed = buf.seal(2)
    expect(sealed.ok).toBe(true)
    if (!sealed.ok) return
    expect(sealed.pcm.length).toBe(4096)
    expect(sealed.pcm[0]).toBeCloseTo(0.1)
    expect(sealed.pcm[2048]).toBeCloseTo(0.2)
    expect(sealed.durationMs).toBe(256)
  })

  it('refuses a gap and a repeat, and keeps what it already has', () => {
    const buf = new PcmTurnBuffer(16_000)
    expect(buf.push(0, frame(2048))).toBe('ok')
    expect(buf.push(2, frame(2048))).toBe('invalid')
    expect(buf.push(0, frame(2048))).toBe('invalid')
    expect(buf.push(1, frame(2048))).toBe('ok')
    expect(buf.seal(2).ok).toBe(true)
  })

  it('stops at the cap: the frame that would pass it is cut and later frames are full', () => {
    const buf = new PcmTurnBuffer(5000)
    expect(buf.push(0, frame(4000))).toBe('ok')
    expect(buf.push(1, frame(4000))).toBe('full')
    expect(buf.push(2, frame(4000))).toBe('full')
    const sealed = buf.seal(3)
    expect(sealed.ok && sealed.pcm.length).toBe(5000)
  })

  it('a seal that expects frames it never received is incomplete, not a guess', () => {
    const buf = new PcmTurnBuffer(16_000)
    buf.push(0, frame(4000))
    expect(buf.seal(3)).toEqual({ ok: false, reason: 'incomplete' })
  })

  it('an empty turn seals as too short', () => {
    expect(new PcmTurnBuffer(16_000).seal(0)).toEqual({ ok: false, reason: 'too_short' })
  })

  it('anything shorter than the minimum speech length is too short', () => {
    const buf = new PcmTurnBuffer(16_000)
    buf.push(0, frame(Math.floor((MIN_SPEECH_MS / 1000) * 16_000) - 16))
    expect(buf.seal(1)).toEqual({ ok: false, reason: 'too_short' })
  })

  it('a non-finite sample does not discard that frame or the words that follow it', () => {
    const buf = new PcmTurnBuffer(16_000)
    const glitch = frame(2048, 0.2)
    glitch[4] = Number.NaN
    const later = frame(2048, 0.3)
    later[2] = Number.POSITIVE_INFINITY
    expect(buf.push(0, glitch)).toBe('ok')
    expect(buf.push(1, later)).toBe('ok')
    const sealed = buf.seal(2)
    expect(sealed.ok).toBe(true)
    if (!sealed.ok) return
    expect(sealed.pcm[4]).toBe(0)
    expect(sealed.pcm[0]).toBeCloseTo(0.2)
    expect(sealed.pcm[2048]).toBeCloseTo(0.3)
    expect(sealed.pcm[2050]).toBe(0)
  })

  it('copies a range for a segment without dropping the rest of the turn', () => {
    const buf = new PcmTurnBuffer(16_000)
    buf.push(0, frame(2000, 0.1))
    buf.push(1, frame(2000, 0.2))
    const mid = buf.copy(1900, 2100)
    expect(mid.length).toBe(200)
    expect(mid[0]).toBeCloseTo(0.1)
    expect(mid[100]).toBeCloseTo(0.2)
    expect(buf.samples).toBe(4000)
    expect(buf.copy(-10, 5).length).toBe(5)
    expect(buf.copy(3000, 3000).length).toBe(0)
    expect(buf.copy(3900, 8000).length).toBe(100)
    expect(buf.seal(2).ok).toBe(true)
  })

  it('zeroes its audio on dispose and refuses anything after', () => {
    const buf = new PcmTurnBuffer(16_000)
    buf.push(0, frame(1024))
    buf.dispose()
    expect(buf.push(1, frame(1024))).toBe('invalid')
    expect(buf.seal(1)).toEqual({ ok: false, reason: 'too_short' })
    expect(buf.copy(0, 10).length).toBe(0)
  })
})
