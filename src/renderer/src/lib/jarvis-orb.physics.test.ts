import { describe, expect, it } from 'vitest'
import {
  JARVIS_DT_DEFAULT_S,
  JARVIS_DT_MAX_S,
  JARVIS_DT_MIN_S,
  jarvisDampFactor,
  jarvisFrameDt,
  jarvisLerpAlpha
} from './jarvis-orb'

describe('Jarvis dt-scaled frame-rate-independent physics helpers', () => {
  it('uses a clean 1/60s step on the first frame and clamps tiny or post-hide deltas', () => {
    expect(JARVIS_DT_DEFAULT_S).toBeCloseTo(1 / 60, 6)
    expect(JARVIS_DT_MIN_S).toBe(0.001)
    expect(JARVIS_DT_MAX_S).toBe(0.2)

    expect(jarvisFrameDt(0, null)).toBe(JARVIS_DT_DEFAULT_S)
    expect(jarvisFrameDt(12.5, null)).toBe(JARVIS_DT_DEFAULT_S)

    // Normal 60 Hz and 120 Hz intervals pass through unclamped.
    expect(jarvisFrameDt(1 + 1 / 60, 1)).toBeCloseTo(1 / 60, 6)
    expect(jarvisFrameDt(1 + 1 / 120, 1)).toBeCloseTo(1 / 120, 6)

    // The calm and resting rates pass through too, or the cloud would run in slow motion.
    for (const fps of [15, 10, 8, 6]) expect(jarvisFrameDt(1 + 1 / fps, 1)).toBeCloseTo(1 / fps, 6)

    // Zero or negative clock jitter clamps to the minimum safe floor.
    expect(jarvisFrameDt(1, 1)).toBe(JARVIS_DT_MIN_S)
    expect(jarvisFrameDt(0.5, 1)).toBe(JARVIS_DT_MIN_S)

    // Long pauses (e.g. overlay hidden for 10 minutes) clamp to 200 ms so particles never explode.
    expect(jarvisFrameDt(601, 1)).toBe(JARVIS_DT_MAX_S)
  })

  it('exponential smoothing matches 60 Hz exactly and stays invariant across 120 Hz and jittery frames', () => {
    for (const k of [0.02, 0.015]) {
      expect(jarvisLerpAlpha(k, 1)).toBeCloseTo(k, 12)

      // Advancing two 120 Hz half-steps lands on the exact same value as one 60 Hz step.
      let at60 = 0
      const target = 28
      at60 += (target - at60) * jarvisLerpAlpha(k, 1)

      let at120 = 0
      const halfAlpha = jarvisLerpAlpha(k, 0.5)
      at120 += (target - at120) * halfAlpha
      at120 += (target - at120) * halfAlpha
      expect(at120).toBeCloseTo(at60, 10)

      // Uneven frames summing to 1 reference frame also land on the same value.
      let jittery = 0
      for (const s of [0.25, 0.45, 0.3]) {
        jittery += (target - jittery) * jarvisLerpAlpha(k, s)
      }
      expect(jittery).toBeCloseTo(at60, 10)
    }
  })

  it('multiplicative damping matches 60 Hz exactly and composes cleanly across frame intervals', () => {
    for (const factor of [0.992, 0.985, 0.94]) {
      expect(jarvisDampFactor(factor, 1)).toBeCloseTo(factor, 12)

      const twoHalfSteps = jarvisDampFactor(factor, 0.5) * jarvisDampFactor(factor, 0.5)
      expect(twoHalfSteps).toBeCloseTo(factor, 10)

      const unevenSteps =
        jarvisDampFactor(factor, 0.2) * jarvisDampFactor(factor, 0.35) * jarvisDampFactor(factor, 0.45)
      expect(unevenSteps).toBeCloseTo(factor, 10)
    }
  })
})
