import { describe, expect, it } from 'vitest'
import { justFinishedSetup, SETUP_REVEAL_WINDOW_MS } from './onboarding-boot'

describe('first launch after setup starts with the bar visible', () => {
  const now = 1_000_000_000

  it('is true only just after setup finished', () => {
    expect(justFinishedSetup({ onboardingDone: true, onboardingDoneAt: now - 4_000 }, now)).toBe(true)
    expect(justFinishedSetup({ onboardingDone: true, onboardingDoneAt: now - SETUP_REVEAL_WINDOW_MS - 1 }, now)).toBe(
      false
    )
  })

  it('is false before setup is done, for an older profile and with no settings', () => {
    expect(justFinishedSetup({ onboardingDone: false, onboardingDoneAt: now }, now)).toBe(false)
    expect(justFinishedSetup({ onboardingDone: true, onboardingDoneAt: 0 }, now)).toBe(false)
    expect(justFinishedSetup(null, now)).toBe(false)
  })
})
