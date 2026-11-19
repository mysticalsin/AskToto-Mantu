/**
 * Calendar events around one instant, with attendee names, from Microsoft Graph. Reuses the Calendars.Read token the
 * agenda already holds (no wider scope, no new consent) and never logs a name or an event body.
 */
import type { AttendeeSuggestionsDeps } from './attendee-suggestions'

export interface GraphAttendeeEventsDeps {
  /** A Calendars.Read access token, or null when there is none (signed out, or consent not granted). */
  token(): Promise<string | null>
  fetch: typeof fetch
}

/** Seam: reads nothing. */
export function createGraphAttendeeEvents(_deps: GraphAttendeeEventsDeps): AttendeeSuggestionsDeps['eventsAt'] {
  return async () => null
}
