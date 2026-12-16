/**
 * In-app + OS notification prompt shown when a calendar meeting starts while
 * "Auto record meetings" is OFF and "Meeting alerts" is ON.
 */
export interface MeetingRecordPromptPayload {
  /** Dedupe key (`${subject}@${startIso}`). */
  meetingKey: string
  subject: string
  startIso: string
  /** Epoch ms when the prompt was emitted. */
  promptedAtMs: number
}

export const MEETING_RECORD_PROMPT_TTL_MS = 2 * 60_000
