import { describe, expect, it } from 'vitest'
import { isSpeechLikeWindow } from '../../../src/shared/vad'
import { steadyNonSpeechBed } from './build-fixtures.mjs'
import { measureSteadyBed, replayWorklet } from './hop-harness.perf.test'

function burst(seconds: number, amplitude: number): Float32Array {
  const n = Math.round(16_000 * seconds)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const syllable = 0.45 + 0.55 * Math.sin((2 * Math.PI * 4 * i) / 16_000)
    out[i] = Math.sin((2 * Math.PI * 180 * i) / 16_000) * syllable * amplitude
  }
  return out
}

describe('worklet replay', () => {
  it('drops silence and emits a modulated burst after a pause', () => {
    const quiet = replayWorklet(new Float32Array(16_000))
    expect(quiet.emits).toEqual([])
    expect(quiet.cpuMs).toBeGreaterThanOrEqual(0)
    expect(quiet.audioSec).toBeCloseTo(1, 5)
    const loud = replayWorklet(concat(burst(2, 0.12), new Float32Array(16_000)))
    expect(loud.emits.length).toBeGreaterThan(0)
    expect(loud.emits.some((emit) => emit.partial === false)).toBe(true)
    expect(loud.emits.every((emit) => emit.atMs >= 0 && emit.audio.length > 0)).toBe(true)
  })

  it('uses 128-sample quanta at 48 kHz', () => {
    const seen: number[] = []
    const samples = burst(0.2, 0.1)
    const original = Float32Array.prototype.subarray
    Float32Array.prototype.subarray = function subarray(start?: number, end?: number) {
      const view = original.call(this, start, end)
      if (this.length > samples.length && view.length > 0) seen.push(view.length)
      return view
    }
    try {
      replayWorklet(samples)
    } finally {
      Float32Array.prototype.subarray = original
    }
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every((length) => length <= 128)).toBe(true)
    expect(seen.some((length) => length === 128)).toBe(true)
  })

  it('keeps a 6 s pink bed at about 0.05 RMS from emitting', () => {
    const bed = steadyNonSpeechBed(6)
    expect(bed.length).toBeGreaterThanOrEqual(16_000 * 6)
    expect(rms(bed)).toBeCloseTo(0.05, 3)
    expect(isSpeechLikeWindow(bed, bed.length)).toBe(false)
    expect(replayWorklet(bed).emits).toEqual([])
    expect(steadyNonSpeechBed(1).length).toBeGreaterThanOrEqual(16_000 * 6)
    expect(steadyNonSpeechBed(Number.NaN).length).toBe(16_000 * 6)
    const rows = measureSteadyBed(1)
    expect(rows).toEqual([
      {
        kind: 'worklet',
        fixture: 'steady-bed',
        repeat: 1,
        worklet_ms_per_audio_s: expect.any(Number)
      }
    ])
    const ms = rows[0]?.worklet_ms_per_audio_s
    expect(typeof ms).toBe('number')
    expect(Number.isFinite(ms)).toBe(true)
    expect(measureSteadyBed(0)).toEqual([])
    expect(measureSteadyBed(Number.NaN)).toEqual([])
  }, 30_000)
})

function rms(samples: Float32Array): number {
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i]! * samples[i]!
  return samples.length === 0 ? 0 : Math.sqrt(sum / samples.length)
}

function concat(left: Float32Array, right: Float32Array): Float32Array {
  const out = new Float32Array(left.length + right.length)
  out.set(left, 0)
  out.set(right, left.length)
  return out
}
