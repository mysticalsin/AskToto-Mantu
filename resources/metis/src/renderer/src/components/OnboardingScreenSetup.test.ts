import { describe, expect, it, vi } from 'vitest'
import { runRightFix } from '../lib/capture-rights-flow'
import { ONBOARDING_RESUME_SETUP_KEY, takeOnboardingResumeSetup } from './OnboardingScreenSetup'

const memory = () => {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k)
  }
}

describe('onboarding resumes on the same step after the Reopen', () => {
  it('Reopen from the setup row marks the step, relaunches, and the next start resumes setup once', async () => {
    const storage = memory()
    const relaunch = vi.fn(async () => undefined)
    await runRightFix(
      'reopen',
      'meetingAudio',
      { captureRightAsk: vi.fn(), repairScreenPermission: vi.fn(), relaunch } as never,
      {
        resumeOnboarding: true,
        storage
      }
    )
    expect(relaunch).toHaveBeenCalledTimes(1)
    expect(storage.getItem(ONBOARDING_RESUME_SETUP_KEY)).toBe('1')
    expect(takeOnboardingResumeSetup(storage)).toBe(true) // the relaunched app lands on "Your setup"
    expect(takeOnboardingResumeSetup(storage)).toBe(false) // consumed: an ordinary relaunch never skips ahead
  })

  it('a Reopen from Settings or Listen (not onboarding) leaves no marker', async () => {
    const storage = memory()
    await runRightFix(
      'reopen',
      'screen',
      { captureRightAsk: vi.fn(), repairScreenPermission: vi.fn(), relaunch: vi.fn(async () => undefined) } as never,
      { storage }
    )
    expect(takeOnboardingResumeSetup(storage)).toBe(false)
  })
})
