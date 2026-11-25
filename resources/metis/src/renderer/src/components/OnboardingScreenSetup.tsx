/**
 * OnboardingScreenSetup.tsx: the resume marker behind onboarding's "Meeting audio & screen" row. A relaunch from
 * the setup scene (ours after a grant, or macOS's own "Quit & Reopen") resumes setup, where OnboardingCaptureRight
 * (the one shared capture-rights flow) then runs the self-tests.
 */
import { useEffect } from 'react'

/** Survives the relaunch a fresh grant needs, so setup resumes where the user left it (then runs the test). */
export const ONBOARDING_RESUME_SETUP_KEY = 'metis.onboarding.resumeSetup'

/** Set while the setup scene is showing (a relaunch from there resumes it) and cleared on every other scene,
 *  so an ordinary relaunch never skips ahead. */
export function markOnboardingResumeSetup(storage: Pick<Storage, 'setItem' | 'removeItem'>, onSetup: boolean): void {
  try {
    if (onSetup) storage.setItem(ONBOARDING_RESUME_SETUP_KEY, '1')
    else storage.removeItem(ONBOARDING_RESUME_SETUP_KEY)
  } catch {
    /* storage unavailable: setup simply starts from the beginning */
  }
}

/** True when the previous process was relaunched from the setup scene; the marker is consumed either way. */
export function takeOnboardingResumeSetup(storage: Pick<Storage, 'getItem' | 'removeItem'>): boolean {
  try {
    const pending = storage.getItem(ONBOARDING_RESUME_SETUP_KEY) === '1'
    storage.removeItem(ONBOARDING_RESUME_SETUP_KEY)
    return pending
  } catch {
    return false
  }
}

// Read once per page load: a state initializer can run twice (StrictMode), and the marker is consumed.
let resumeSetupDecision: boolean | null = null
export function resumeSetupAtLoad(): boolean {
  if (resumeSetupDecision === null) {
    try {
      resumeSetupDecision = takeOnboardingResumeSetup(window.localStorage)
    } catch {
      resumeSetupDecision = false
    }
  }
  return resumeSetupDecision
}

/** Marks (or clears) the resume point while the setup scene is showing. */
export function useResumeSetupMarker(onSetup: boolean): void {
  useEffect(() => {
    try {
      markOnboardingResumeSetup(window.localStorage, onSetup)
    } catch {
      /* storage unavailable */
    }
  }, [onSetup])
}
