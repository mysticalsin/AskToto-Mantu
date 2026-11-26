import { afterEach, describe, expect, it, vi } from 'vitest'
import { runRightFix } from '../lib/capture-rights-flow'
import {
  ONBOARDING_RESUME_SETUP_KEY,
  clearOnboardingResumeSetup,
  resetOnboardingResumeSetupForTests,
  resumeSetupAtLoad,
  takeOnboardingResumeSetup
} from './OnboardingScreenSetup'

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

describe('clearOnboardingResumeSetup', () => {
  afterEach(() => {
    if (typeof resetOnboardingResumeSetupForTests === 'function') resetOnboardingResumeSetupForTests()
    vi.unstubAllGlobals()
  })

  it('clearing a missing marker leaves the next take false', () => {
    const storage = memory()
    clearOnboardingResumeSetup(storage)
    expect(takeOnboardingResumeSetup(storage)).toBe(false)
  })

  it('removes the marker so the next take is false', () => {
    const storage = memory()
    storage.setItem(ONBOARDING_RESUME_SETUP_KEY, '1')
    clearOnboardingResumeSetup(storage)
    expect(storage.getItem(ONBOARDING_RESUME_SETUP_KEY)).toBeNull()
    expect(takeOnboardingResumeSetup(storage)).toBe(false)
  })

  it('removes a malformed marker and ignores storage that throws', () => {
    const storage = memory()
    storage.setItem(ONBOARDING_RESUME_SETUP_KEY, 'yes')
    clearOnboardingResumeSetup(storage)
    expect(storage.getItem(ONBOARDING_RESUME_SETUP_KEY)).toBeNull()
    expect(takeOnboardingResumeSetup(storage)).toBe(false)
    const broken = {
      removeItem: (): void => {
        throw new Error('storage denied')
      }
    }
    expect(() => clearOnboardingResumeSetup(broken)).not.toThrow()
  })

  it('resetOnboardingResumeSetupForTests lets a later load read storage again', () => {
    const storage = memory()
    vi.stubGlobal('window', { localStorage: storage })
    vi.stubGlobal('localStorage', storage)
    storage.setItem(ONBOARDING_RESUME_SETUP_KEY, '1')
    resetOnboardingResumeSetupForTests()
    expect(resumeSetupAtLoad()).toBe(true)
    storage.setItem(ONBOARDING_RESUME_SETUP_KEY, '1')
    expect(resumeSetupAtLoad()).toBe(true)
    resetOnboardingResumeSetupForTests()
    storage.removeItem(ONBOARDING_RESUME_SETUP_KEY)
    expect(resumeSetupAtLoad()).toBe(false)
  })
})
