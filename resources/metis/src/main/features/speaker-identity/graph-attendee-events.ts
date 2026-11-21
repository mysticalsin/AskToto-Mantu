/**
 * Calendar events around one instant, with attendee names, from Microsoft Graph. Reuses the Calendars.Read token the
 * agenda already holds (no wider scope, no new consent) and never logs a name or an event body.
 */
import { EVENT_LEAD_MS, type AttendeeSuggestionsDeps, type CalendarEventSpan } from './attendee-suggestions'

const GRAPH = 'https://graph.microsoft.com/v1.0'
const GRAPH_TIMEOUT_MS = 10_000

export interface GraphAttendeeEventsDeps {
  /** A Calendars.Read access token, or null when there is none (signed out, or consent not granted). */
  token(): Promise<string | null>
  fetch: typeof fetch
}

/** Graph returns UTC wall time without a zone suffix and up to seven fractional digits. */
function utcMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null
  const trimmed = value.replace(/(\.\d{3})\d+/, '$1')
  const ms = Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(trimmed) ? trimmed : `${trimmed}Z`)
  return Number.isFinite(ms) ? ms : null
}

interface GraphEvent {
  start?: { dateTime?: unknown }
  end?: { dateTime?: unknown }
  organizer?: { emailAddress?: { name?: unknown; address?: unknown } }
  attendees?: Array<{ type?: unknown; emailAddress?: { name?: unknown; address?: unknown } }>
}

export function createGraphAttendeeEvents(deps: GraphAttendeeEventsDeps): AttendeeSuggestionsDeps['eventsAt'] {
  return async (at) => {
    const token = await deps.token()
    if (!token) return null
    const url =
      `${GRAPH}/me/calendarView?startDateTime=${encodeURIComponent(new Date(at).toISOString())}` +
      `&endDateTime=${encodeURIComponent(new Date(at + EVENT_LEAD_MS).toISOString())}` +
      '&$select=start,end,attendees,organizer&$top=10'
    const res = await deps.fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="UTC"' },
      signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS)
    })
    if (!res.ok) return null
    const data = (await res.json()) as { value?: unknown }
    if (!Array.isArray(data.value)) return null
    const spans: CalendarEventSpan[] = []
    for (const event of data.value as GraphEvent[]) {
      const start = utcMs(event?.start?.dateTime)
      const end = utcMs(event?.end?.dateTime)
      if (start === null || end === null) continue
      // The organizer is often not in the attendee list of their own event.
      const listed = Array.isArray(event.attendees) ? event.attendees : []
      const people = [{ emailAddress: event.organizer?.emailAddress }, ...listed]
      spans.push({
        start,
        end,
        attendees: people
          .filter((a) => (a as { type?: unknown })?.type !== 'resource' && a?.emailAddress)
          .map((a) => ({
            name: typeof a?.emailAddress?.name === 'string' ? a.emailAddress.name : undefined,
            address: typeof a?.emailAddress?.address === 'string' ? a.emailAddress.address : undefined
          }))
      })
    }
    return spans
  }
}
