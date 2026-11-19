/**
 * Names from the calendar invite for a meeting, offered as suggestions in the rename popover. They are never applied
 * by this code: a person name reaches a transcript only when the user picks it or a voiceprint matched.
 */
import type { SpeakerSuggestions } from '@shared/speaker-identity-ipc'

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

export interface AttendeeSuggestionsDeps {
  /** Events whose interval contains `at`, or null when the calendar could not be read. */
  eventsAt(at: number): Promise<readonly CalendarEventSpan[] | null>
  /** The signed-in operator, who is never a suggestion for someone else's voice. */
  operator(): { name?: string; email?: string }
}

/** Seam: no suggestions. */
export async function suggestAttendees(
  _deps: AttendeeSuggestionsDeps,
  _startedAt: number
): Promise<SpeakerSuggestions> {
  return { source: 'none', names: [] }
}
