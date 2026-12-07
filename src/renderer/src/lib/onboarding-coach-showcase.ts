/**
 * Onboarding coach showcase. The coach is presented on the right during the coach step.
 * It is not an overlay position and not a Settings switch.
 * Contract: docs/design/ONBOARDING-COACH-SHOWCASE.md
 */

export const ONBOARDING_COACH_HEADING = 'You have a coach'
export const ONBOARDING_COACH_LEAD =
  'It lives on the right and slides in beside your meeting with customer context. It is not a setting you choose.'
export const ONBOARDING_COACH_CAPTION = 'The coach slides in from the right.'
export const ONBOARDING_COACH_CUE = 'Who they are, and what came up before.'
export const ONBOARDING_COACH_CUE_LATE = 'The top bar stays the transcript and your questions.'

/** DESIGN.md motion budget: 320-380ms in. The cue uses the 180ms panel-in. */
export const COACH_SHOWCASE_SLIDE_IN_MS = 360
export const COACH_SHOWCASE_DISC_MS = 360
export const COACH_SHOWCASE_CUE_MS = 180

export type CoachShowcasePhase = 'in' | 'settled'

export function coachShowcaseInitialPhase(reducedMotion: boolean): CoachShowcasePhase {
  return reducedMotion ? 'settled' : 'in'
}

export function coachShowcaseAfterSlide(phase: CoachShowcasePhase): CoachShowcasePhase {
  return phase === 'in' ? 'settled' : phase
}

export function prefersReducedCoachMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}
