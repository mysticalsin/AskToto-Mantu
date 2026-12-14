import { describe, expect, it } from 'vitest'
import {
  ONBOARDING_WINDOWED_MIN_HEIGHT,
  ONBOARDING_WINDOWED_MIN_WIDTH,
  onboardingWindowedBounds
} from './onboarding-window'

describe('onboardingWindowedBounds', () => {
  it('centers a desktop-sized window inside the display workArea', () => {
    const rect = onboardingWindowedBounds({ x: 0, y: 25, width: 1512, height: 900 })
    expect(rect.width).toBe(1210)
    expect(rect.height).toBe(756)
    expect(rect.x).toBe(151)
    expect(rect.y).toBe(97)
    expect(rect.x + rect.width).toBeLessThanOrEqual(1512)
    expect(rect.y + rect.height).toBeLessThanOrEqual(925)
  })

  it('clamps to smaller displays without overflowing workArea', () => {
    const rect = onboardingWindowedBounds({ x: 100, y: 40, width: 800, height: 600 })
    expect(rect).toEqual({ x: 100, y: 40, width: 800, height: 600 })
  })

  it('keeps sensible minimum resize limits', () => {
    expect(ONBOARDING_WINDOWED_MIN_WIDTH).toBe(760)
    expect(ONBOARDING_WINDOWED_MIN_HEIGHT).toBe(560)
  })
})
