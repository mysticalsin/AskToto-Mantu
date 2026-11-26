import { meetingKeyOf } from '@shared/live-coach/consent'
import type { CalendarEventWithSensitivity } from '../../calendar'

/** One calendar event as the brief needs it. `sensitivity` is the calendar's own label. */
export type CoachCalendarEvent = CalendarEventWithSensitivity

export interface Counterpart {
  meetingKey: string
  title: string
  startMs: number
  /** Calendar end, so a live call can time the wrap-up without assuming thirty minutes. */
  endMs?: number
  orgs: string[]
  /** Attendee address domains, when the calendar gave them. Read by company intel for the outside company only. */
  domains?: string[]
  restricted: boolean
}

export interface CounterpartSource {
  /**
   * The first meeting that has not started. With `inProgress` (an on-demand ask), the meeting under way is the answer
   * when nothing else is ahead; the timer never asks for it, so a back-to-back meeting still gets its T-10 brief.
   */
  next(nowMs: number, options?: { inProgress?: boolean }): Promise<Counterpart | null>
  /** The meetings under way, or about to begin within the early-join window. A call recorded now can be one of them. */
  underWay(nowMs: number): Promise<Counterpart[]>
}

/** The calendar is asked at most this often; the schedule ticks once a minute. */
export const COUNTERPART_REFRESH_MS = 5 * 60_000

/** A call recorded this long before a meeting starts still belongs to it: people join a little early. */
export const EARLY_JOIN_MS = 2 * 60_000

/** Events the owner marked private or confidential are never briefed. */
export const isRestricted = (sensitivity: string | null): boolean =>
  sensitivity === 'private' || sensitivity === 'confidential'

/**
 * The next meeting that has not started, from a calendar read that is reused for a few minutes. An unreadable calendar
 * is no meeting. The key is derived from the start time like the consent key.
 */
export function createCounterpartSource(deps: {
  events(nowMs: number): Promise<CoachCalendarEvent[] | null>
}): CounterpartSource {
  let cached: { at: number; events: CoachCalendarEvent[] } | null = null
  /** Meetings that have not ended, soonest first, from the reused calendar read. An unreadable calendar is none. */
  async function open(nowMs: number): Promise<CoachCalendarEvent[]> {
    if (!cached || nowMs - cached.at >= COUNTERPART_REFRESH_MS || nowMs < cached.at) {
      const events = await deps.events(nowMs)
      if (!events) return []
      cached = { at: nowMs, events }
    }
    return cached.events.filter((e) => !e.allDay && e.endMs > nowMs).sort((a, b) => a.startMs - b.startMs)
  }
  const asCounterpart = (e: CoachCalendarEvent): Counterpart => ({
    meetingKey: meetingKeyOf(e.startMs),
    title: e.subject,
    startMs: e.startMs,
    endMs: e.endMs,
    orgs: e.attendeeOrgs,
    ...(e.attendeeDomains ? { domains: e.attendeeDomains } : {}),
    restricted: isRestricted(e.sensitivity)
  })
  return {
    async underWay(nowMs) {
      return (await open(nowMs)).filter((e) => e.startMs <= nowMs + EARLY_JOIN_MS).map(asCounterpart)
    },
    async next(nowMs, options) {
      const meetings = await open(nowMs)
      const upcoming = meetings.find((e) => e.startMs > nowMs) ?? (options?.inProgress ? meetings[0] : undefined)
      return upcoming ? asCounterpart(upcoming) : null
    }
  }
}
