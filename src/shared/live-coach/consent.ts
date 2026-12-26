import { z } from 'zod'

/** Whether the person said yes to the coach for one meeting. `unset` means nobody has been asked yet. */
export type ConsentState = 'unset' | 'accepted' | 'refused'

/** Only an explicit yes lets the coach run. Unset and refused are the same to every live path. */
export function coachMayRun(c: ConsentState): boolean {
  return c === 'accepted'
}

/** Days a consent decision is kept before the store drops it. The data disclosure states this number. */
export const COACH_CONSENT_RETENTION_DAYS = 30

/** One meeting's consent is keyed by its start time. Both sides derive the key here, so they cannot drift. */
export const meetingKeyOf = (startedAtMs: number): string => String(Math.trunc(startedAtMs))

const MeetingKeySchema = z.string().regex(/^\d{1,16}$/)

export const ConsentGetRequestSchema = z.object({ meetingKey: MeetingKeySchema }).strict()
export type ConsentGetRequest = z.infer<typeof ConsentGetRequestSchema>

export const ConsentSetRequestSchema = z
  .object({ meetingKey: MeetingKeySchema, state: z.enum(['accepted', 'refused']) })
  .strict()
export type ConsentSetRequest = z.infer<typeof ConsentSetRequestSchema>

export const ConsentReplySchema = z.object({ state: z.enum(['unset', 'accepted', 'refused']) }).strict()
export type ConsentReply = z.infer<typeof ConsentReplySchema>

/** Listen starts seconds or minutes from the calendar start, never on its millisecond. */
const AROUND_START_MS = 10 * 60_000

export function recordingIsThatMeeting(recordingKey: string, meetingKey: string): boolean {
  return recordingKey === meetingKey || Math.abs(Number(recordingKey) - Number(meetingKey)) <= AROUND_START_MS
}
