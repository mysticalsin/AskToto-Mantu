import { describe, expect, it } from 'vitest'
import { makeAgc } from './agc'

const SR = 16_000
const Q = 128

/** Voiced-looking signal at a given RMS: a tone under a 4 Hz syllable envelope, silent inside each gap (seconds). */
function speech(seconds: number, rms: number, gaps: Array<[number, number]> = []): Float32Array {
  const out = new Float32Array(Math.round(seconds * SR))
  let energy = 0
  for (let i = 0; i < out.length; i++) {
    const t = i / SR
    if (gaps.some(([a, b]) => t >= a && t < b)) continue
    out[i] = Math.sin(2 * Math.PI * 220 * t) * (0.55 + 0.45 * Math.sin(2 * Math.PI * 4 * t))
    energy += out[i] * out[i]
  }
  const scale = rms / Math.sqrt(energy / Math.max(1, out.filter((v) => v !== 0).length))
  return out.map((v) => v * scale)
}

function noise(seconds: number, rms: number, seed = 1): Float32Array {
  let x = seed
  const out = new Float32Array(Math.round(seconds * SR))
  for (let i = 0; i < out.length; i++) {
    x = (x * 1664525 + 1013904223) >>> 0
    out[i] = ((x / 0xffffffff) * 2 - 1) * rms * Math.sqrt(3)
  }
  return out
}

function run(pcm: Float32Array, followQuieter = false): { out: Float32Array; agc: ReturnType<typeof makeAgc> } {
  const agc = makeAgc(followQuieter)
  const out = new Float32Array(pcm)
  for (let i = 0; i < out.length; i += Q)
    agc.process(out.subarray(i, Math.min(out.length, i + Q)), Math.min(Q, out.length - i))
  return { out, agc }
}

const rmsOf = (x: Float32Array, from = 0, to = x.length): number => {
  let s = 0
  for (let i = from; i < to; i++) s += x[i] * x[i]
  return Math.sqrt(s / Math.max(1, to - from))
}

describe('automatic gain for the live worklet', () => {
  it('lifts very quiet speech to a usable level', () => {
    const { out } = run(speech(6, 0.002))
    expect(rmsOf(out, 2 * SR)).toBeGreaterThan(0.06)
    expect(rmsOf(out, 2 * SR)).toBeLessThan(0.2)
  })

  it('lifts speech from -45 dBFS and from -60 dBFS to about the same level', () => {
    const a = rmsOf(run(speech(6, 0.0056)).out, 2 * SR)
    const b = rmsOf(run(speech(6, 0.001)).out, 2 * SR)
    expect(Math.abs(20 * Math.log10(a / b))).toBeLessThan(4)
  })

  it('passes speech that is already at a normal level through unchanged', () => {
    const pcm = speech(4, 0.15)
    const { out, agc } = run(pcm)
    expect(agc.gain()).toBeCloseTo(1, 3)
    let worst = 0
    for (let i = 0; i < pcm.length; i++) worst = Math.max(worst, Math.abs(out[i] - pcm[i]))
    expect(worst).toBeLessThan(1e-6)
  })

  it('never attenuates', () => {
    for (const rms of [0.05, 0.12, 0.3]) {
      const { agc } = run(speech(3, rms))
      expect(agc.gain()).toBeGreaterThanOrEqual(1)
    }
  })

  it('does not lift a steady sound that is already running when the stream opens, nor one that starts later', () => {
    const hum = noise(12, 0.004, 3)
    expect(rmsOf(run(hum).out)).toBeLessThan(0.0075)
    const later = new Float32Array(16 * SR)
    later.set(noise(8, 0.0002, 5), 0)
    later.set(noise(8, 0.004, 6), 8 * SR) // a fan switches on after 8 s of a quiet room
    const { out } = run(later)
    expect(rmsOf(out, 10 * SR, 16 * SR)).toBeLessThan(0.0075)
  })

  it('does not lift digital silence, a quiet room or a steady hum into a window', () => {
    const emitGate = 0.005 // the worklet drops a window below this RMS
    expect(rmsOf(run(new Float32Array(10 * SR)).out)).toBe(0)
    expect(rmsOf(run(noise(10, 0.0003)).out)).toBeLessThan(emitGate) // -70 dBFS room tone
    expect(rmsOf(run(noise(10, 0.001)).out)).toBeLessThan(emitGate) // -60 dBFS
    expect(rmsOf(run(noise(10, 0.003)).out)).toBeLessThan(emitGate) // -50 dBFS steady noise
  })

  it('keeps the noise between sentences under the emit gate while the speech itself is lifted', () => {
    const quiet = speech(12, 0.003, [[4, 7]])
    const room = noise(12, 0.0004, 7)
    const mixed = quiet.map((v, i) => v + room[i])
    const { out } = run(mixed)
    expect(rmsOf(out, 5 * SR, 6.5 * SR)).toBeLessThan(0.005) // inside the pause
    expect(rmsOf(out, 9 * SR, 12 * SR)).toBeGreaterThan(0.06) // speech after it
  })

  it('limits loud transients after a high gain instead of clipping', () => {
    const pcm = speech(4, 0.002)
    for (let i = 3 * SR; i < 3 * SR + 400; i++) pcm[i] = 0.9 * Math.sin(i / 3) // a cough or a door
    const { out } = run(pcm)
    let peak = 0
    for (const v of out) peak = Math.max(peak, Math.abs(v))
    expect(peak).toBeLessThanOrEqual(1)
  })

  it('does not clip the first word after silence, nor a louder voice after a quiet one', () => {
    const clipped = (x: Float32Array, from: number, to: number): number => {
      let n = 0
      for (let i = from; i < to; i++) if (Math.abs(x[i]) > 0.85) n++
      return n / (to - from)
    }
    const first = new Float32Array(6 * SR)
    first.set(speech(4, 0.004), 1 * SR) // silence, then a quiet voice
    expect(clipped(run(first).out, 0, 6 * SR)).toBeLessThan(0.002)
    const swap = new Float32Array(12 * SR)
    swap.set(speech(5, 0.002), 0) // a quiet speaker, then a pause, then a loud one
    swap.set(speech(5, 0.12), 6 * SR)
    expect(clipped(run(swap).out, 6 * SR, 12 * SR)).toBeLessThan(0.002)
  })

  it('snaps to the level during the first words, so the start of a quiet meeting is not lost', () => {
    const { out } = run(speech(2, 0.002))
    expect(rmsOf(out, Math.round(0.6 * SR), Math.round(1.2 * SR))).toBeGreaterThan(0.04)
  })

  it('lifts a quiet voice that answers a loud one after a pause', () => {
    const pcm = new Float32Array(9 * SR)
    pcm.set(speech(4, 0.1), 0)
    pcm.set(speech(4, 0.004), 5 * SR) // -48 dBFS, one second after the loud voice
    const { out } = run(pcm, true)
    expect(rmsOf(out, 6 * SR, 9 * SR)).toBeGreaterThan(0.06)
  })

  it('leaves two normal voices with a pause between them unchanged', () => {
    const pcm = new Float32Array(9 * SR)
    pcm.set(speech(4, 0.2), 0)
    pcm.set(speech(4, 0.13), 5 * SR)
    const { out } = run(pcm, true)
    let worst = 0
    for (let i = 0; i < pcm.length; i++) worst = Math.max(worst, Math.abs(out[i] - pcm[i]))
    expect(worst).toBeLessThan(1e-6)
  })

  it('keeps the far end left in the microphone low after the user spoke', () => {
    const pcm = new Float32Array(9 * SR)
    pcm.set(speech(4, 0.1), 0)
    pcm.set(speech(4, 0.0032), 5 * SR) // -50 dBFS of residual echo
    const { out } = run(pcm)
    expect(rmsOf(out, 6 * SR, 9 * SR)).toBeLessThan(0.005) // the worklet's emit gate
  })

  it('is deterministic and handles an empty block', () => {
    const agc = makeAgc()
    agc.process(new Float32Array(0), 0)
    expect(agc.gain()).toBe(1)
    const a = run(speech(2, 0.004)).out
    const b = run(speech(2, 0.004)).out
    expect(Array.from(a.slice(0, 500))).toEqual(Array.from(b.slice(0, 500)))
  })
})
