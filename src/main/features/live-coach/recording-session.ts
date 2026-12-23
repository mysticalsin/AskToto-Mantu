/** The recording session main itself owns, so the live coach never trusts a meeting time the page names. */
import { meetingKeyOf } from '@shared/live-coach/consent'
import type { CoachConsent } from './consent-store'

let startedAt: number | null = null
let meetingStart: number | null = null
const endListeners = new Set<(meeting: number | null) => void>()

/** Runs when a recording ends, with the start time of the meeting that recording was admitted for (null for none). */
export function onRecordingEnded(listener: (meeting: number | null) => void): () => void {
  endListeners.add(listener)
  return () => void endListeners.delete(listener)
}

/**
 * Called after main accepted a start (`true`) or a stop (`false`), and by main's listening state going off on its
 * own. `meeting` is the start time main admitted for the meeting; a start that names none admits no consent key.
 */
export function noteRecording(on: boolean, now: number = Date.now(), meeting?: number): void {
  const ended = on ? undefined : meetingStart
  startedAt = on ? now : null
  meetingStart = on && meeting !== undefined ? meeting : null
  if (ended !== undefined) {
    for (const listener of endListeners) {
      try {
        listener(ended)
      } catch {
        // A listener never changes what the recording state says.
      }
    }
  }
}

/** Main's own clock reading when the current recording began, or null while nothing is recording. */
export function recordingStartedAt(): number | null {
  return startedAt
}

/** The start time main admitted for the running meeting, or null. */
export function recordingMeetingStart(): number | null {
  return meetingStart
}

/** True only for the key of the meeting main admitted for the current recording. */
export function isRecordingMeetingKey(meetingKey: string): boolean {
  return meetingStart !== null && meetingKey === meetingKeyOf(meetingStart)
}

/**
 * Consent that only counts inside the recording it was given in, for the meeting main admitted. The meeting key comes
 * from the page, so it is never enough on its own: a key that is not the current meeting's is refused, a decision
 * recorded before this recording began is not honoured, and with nothing recording no decision is read or written.
 * `since` returns the moment a decision must not predate; the QA harness has no recording of its own and passes zero
 * and a check that admits any key.
 */
export function consentForRecording(
  store: CoachConsent,
  since: () => number | null = recordingStartedAt,
  admits: (meetingKey: string) => boolean = isRecordingMeetingKey
): CoachConsent {
  return {
    async get(meetingKey) {
      const from = since()
      return from === null || !admits(meetingKey) ? 'unset' : store.get(meetingKey, from)
    },
    async set(meetingKey, state) {
      return since() === null || !admits(meetingKey) ? false : store.set(meetingKey, state)
    }
  }
}
