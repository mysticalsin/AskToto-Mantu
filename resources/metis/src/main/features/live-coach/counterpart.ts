import type { CalendarEventWithSensitivity } from '../../calendar'

/** One calendar event as the brief needs it. `sensitivity` is the calendar's own label. */
export type CoachCalendarEvent = CalendarEventWithSensitivity

export interface Counterpart {
  meetingKey: string
  title: string
  startMs: number
  orgs: string[]
  restricted: boolean
}

export interface CounterpartSource {
  next(nowMs: number): Promise<Counterpart | null>
}

/** The calendar is asked at most this often; the schedule ticks once a minute. */
export const COUNTERPART_REFRESH_MS = 5 * 60_000

/** Seam: nothing is restricted yet. */
export const isRestricted = (_sensitivity: string | null): boolean => false

/** Seam: no meeting yet. */
export function createCounterpartSource(_deps: {
  events(nowMs: number): Promise<CoachCalendarEvent[] | null>
}): CounterpartSource {
  return { next: async () => null }
}
