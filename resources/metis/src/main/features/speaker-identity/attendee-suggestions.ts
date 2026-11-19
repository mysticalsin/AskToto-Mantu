/**
 * Names from the calendar invite for a meeting, offered as suggestions in the rename popover. They are never applied
 * by this code: a person name reaches a transcript only when the user picks it or a voiceprint matched.
 */
import { validateSpeakerName, type SpeakerSuggestions } from '@shared/speaker-identity-ipc'

export const MAX_SUGGESTIONS = 20

export interface CalendarAttendee {
  name?: string
  address?: string
}

export interface CalendarEventSpan {
  /** Epoch milliseconds. */
  start: number
  end: number
  attendees: readonly CalendarAttendee[]
}

/** People open the app a little before an invite starts, so an event starting this soon after `startedAt` still counts. */
export const EVENT_LEAD_MS = 5 * 60 * 1000

export interface AttendeeSuggestionsDeps {
  /** Events that contain `at` or start within EVENT_LEAD_MS after it, or null when the calendar could not be read. */
  eventsAt(at: number): Promise<readonly CalendarEventSpan[] | null>
  /** The signed-in operator, who is never a suggestion for someone else's voice. */
  operator(): { name?: string; email?: string }
}

const NONE: SpeakerSuggestions = { source: 'none', names: [] }
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/gu
const same = (a: string | undefined, b: string | undefined): boolean =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * The attendee names (the organizer included) of the one event that was running at `startedAt`, or, when none was, the
 * one that starts within EVENT_LEAD_MS after it. Zero events, several overlapping events, an unreadable calendar or an
 * event with nobody else on it all answer "none": a guess between two invites would be wrong as often as right.
 */
export async function suggestAttendees(deps: AttendeeSuggestionsDeps, startedAt: number): Promise<SpeakerSuggestions> {
  let events: readonly CalendarEventSpan[] | null
  try {
    events = await deps.eventsAt(startedAt)
  } catch {
    return NONE
  }
  const all = events ?? []
  const running = all.filter((event) => event.start <= startedAt && startedAt <= event.end)
  const starting = all.filter((event) => startedAt < event.start && event.start - startedAt <= EVENT_LEAD_MS)
  const candidates = running.length > 0 ? running : starting
  if (candidates.length !== 1) return NONE

  const operator = deps.operator()
  const seen = new Set<string>()
  const names: string[] = []
  for (const attendee of candidates[0].attendees) {
    if (same(attendee.name, operator.name) || same(attendee.address, operator.email)) continue
    const name = validateSpeakerName((attendee.name ?? '').replace(CONTROL_CHARS, ' '))
    if (!name || seen.has(name.toLowerCase())) continue
    seen.add(name.toLowerCase())
    names.push(name)
    if (names.length === MAX_SUGGESTIONS) break
  }
  return names.length > 0 ? { source: 'calendar', names } : NONE
}
