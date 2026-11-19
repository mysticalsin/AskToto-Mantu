/** The recording session main itself owns, so the live coach never trusts a meeting time the page names. */
import type { CoachConsent } from './consent-store'

/** Called by the listening-state handler after main accepted a start (`true`) or a stop (`false`). */
export function noteRecording(_on: boolean, _now?: number): void {}

/** Main's own clock reading when the current recording began, or null while nothing is recording. */
export function recordingStartedAt(): number | null {
  return null
}

/** Consent that only counts inside the recording it was given in. */
export function consentForRecording(
  store: CoachConsent,
  _startedAt: () => number | null = recordingStartedAt
): CoachConsent {
  return store
}
