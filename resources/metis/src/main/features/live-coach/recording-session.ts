/** The recording session main itself owns, so the live coach never trusts a meeting time the page names. */
import type { CoachConsent } from './consent-store'

let startedAt: number | null = null

/** Called by the listening-state handler after main accepted a start (`true`) or a stop (`false`). */
export function noteRecording(on: boolean, now: number = Date.now()): void {
  startedAt = on ? now : null
}

/** Main's own clock reading when the current recording began, or null while nothing is recording. */
export function recordingStartedAt(): number | null {
  return startedAt
}

/**
 * Consent that only counts inside the recording it was given in. The meeting key comes from the page, so it is never
 * enough on its own: a decision recorded before this recording began is not honoured, which refuses a reused old key,
 * and with nothing recording no decision is read or written. `since` returns the moment a decision must not predate;
 * the QA harness has no recording of its own and passes zero.
 */
export function consentForRecording(
  store: CoachConsent,
  since: () => number | null = recordingStartedAt
): CoachConsent {
  return {
    async get(meetingKey) {
      const from = since()
      return from === null ? 'unset' : store.get(meetingKey, from)
    },
    async set(meetingKey, state) {
      return since() === null ? false : store.set(meetingKey, state)
    }
  }
}
