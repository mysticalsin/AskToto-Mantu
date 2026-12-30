/**
 * Today's Outlook / Microsoft 365 agenda, read-only, via Microsoft Graph.
 *
 * Uses the Graph access token obtained at Azure-AD sign-in (getGraphToken → acquireTokenSilent over the
 * encrypted MSAL cache). Read-only (Calendars.Read). The token never leaves the main process and is never
 * logged. When there's no token (SSO unconfigured, signed out, or consent not yet granted) we return
 * needsConsent so the UI can offer a one-click connect (re-runs sign-in) instead of erroring.
 */
import { isConsumerMailDomain } from '@shared/consumer-mail'
import { getGraphToken, getGraphTokenOutcome } from './auth'
import { auditLog, mainLog } from './logger'
import type { CalendarEvent, CalendarTodayResult } from '@shared/ipc'
import { safeHref } from '@shared/safe-url'

const GRAPH = 'https://graph.microsoft.com/v1.0'

// Nothing above this call has a deadline — the IPC handler, preload and AgendaView all just await — and a
// proxy or captive portal that completes the handshake then drops the socket would otherwise ride undici's
// 300 s default, leaving the tray panel on "Loading agenda…" for five minutes. Same bound as every other
// outbound call in main (license.ts's ACTIVATE_TIMEOUT_MS); Graph answers a 25-event calendarView in ~1 s.
const GRAPH_TIMEOUT_MS = 10_000
/** A day is read page by page; this bounds a runaway calendar at a few hundred events. */
const MAX_DAY_PAGES = 8

/** Wall-clock offset of `tz` at instant `at`, in ms east of UTC. Node exposes no offset accessor, so we
 *  format the instant in the zone and diff against UTC — that keeps half-hour zones and DST honest. */
function zoneOffsetMs(tz: string, at: Date): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  }).formatToParts(at)
  const num = (type: string): number => Number(parts.find((p) => p.type === type)?.value)
  const wall = Date.UTC(num('year'), num('month') - 1, num('day'), num('hour'), num('minute'), num('second'))
  return Math.round((wall - at.getTime()) / 60000) * 60000 // zone offsets are whole minutes
}

/** The instant of 00:00 local time on calendar date `ymd` ("YYYY-MM-DD") in `tz`. */
function zonedMidnight(tz: string, ymd: string): Date {
  const wall = Date.parse(`${ymd}T00:00:00Z`)
  // Probe the offset twice: the first probe samples the wrong instant whenever the zone shifted that day.
  const approx = wall - zoneOffsetMs(tz, new Date(wall))
  return new Date(wall - zoneOffsetMs(tz, new Date(approx)))
}

/** Today's [00:00, next-00:00) in the given IANA timezone, as absolute (offset-bearing) instants. Graph
 *  interprets calendarView's startDateTime/endDateTime by the offset carried in the value and is NOT
 *  impacted by Prefer: outlook.timezone — that header only picks the zone of the *response*. Naive bounds
 *  therefore query a UTC day, so a Tokyo user's morning standup falls outside "today". */
/**
 * The zone name is renderer-supplied and lands verbatim inside the `Prefer: outlook.timezone="..."` request
 * header, so it must be an IANA identifier and nothing else: no quotes, no CR/LF, no header-shaped text.
 * Anything that does not look like one, or that the runtime does not know, falls back to UTC. Fail-safe,
 * never an error: a bad zone must not cost the user their agenda.
 */
const IANA_ZONE = /^[A-Za-z][A-Za-z0-9_+\-]{0,31}(\/[A-Za-z0-9_+\-]{1,32}){0,3}$/
export function safeTimeZone(tz: unknown): string {
  if (typeof tz !== 'string' || !tz || !IANA_ZONE.test(tz)) return 'UTC'
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return tz
  } catch {
    return 'UTC'
  }
}

function todayBounds(tz: string): { start: string; end: string } {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date()) // "YYYY-MM-DD" in en-CA
  const next = new Date(`${today}T00:00:00Z`)
  next.setUTCDate(next.getUTCDate() + 1)
  return {
    start: zonedMidnight(tz, today).toISOString(),
    end: zonedMidnight(tz, next.toISOString().slice(0, 10)).toISOString()
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toEvent(ev: any): CalendarEvent {
  return {
    subject: typeof ev?.subject === 'string' && ev.subject ? ev.subject : '(no subject)',
    start: ev?.start?.dateTime || '',
    end: ev?.end?.dateTime || '',
    allDay: !!ev?.isAllDay,
    location: ev?.location?.displayName || undefined,
    online: !!ev?.onlineMeeting?.joinUrl,
    joinUrl: safeHref(ev?.onlineMeeting?.joinUrl) || undefined,
    attendees: Array.isArray(ev?.attendees) ? ev.attendees.length : 0
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toAlertEvent(ev: any): CalendarEvent {
  const base = toEvent(ev)
  const attendeeList = Array.isArray(ev?.attendees)
    ? ev.attendees.map((a: { emailAddress?: { name?: unknown; address?: unknown } }) => ({
        name: typeof a?.emailAddress?.name === 'string' ? a.emailAddress.name : undefined,
        email: typeof a?.emailAddress?.address === 'string' ? a.emailAddress.address : undefined
      }))
    : undefined
  const sensitivity = typeof ev?.sensitivity === 'string' ? ev.sensitivity.toLowerCase() : ''
  const isPrivate = sensitivity === 'private' || sensitivity === 'confidential'
  return {
    ...base,
    ...(attendeeList ? { attendeeList } : {}),
    ...(isPrivate ? { isPrivate: true } : {})
  }
}

export async function calendarToday(tz: string): Promise<CalendarTodayResult> {
  // Legacy renderer path: health metadata is connector-only.
  const outcome = await getGraphTokenOutcome(['Calendars.Read'])
  // Offline is not a missing permission: only a refused or absent sign-in asks to connect again.
  if (!outcome.ok) {
    if (outcome.reason === 'transient') return { ok: false, error: 'Calendar unavailable \u2014 try again.' }
    return { ok: false, needsConsent: true }
  }
  const { healthSignal: _healthSignal, ...legacy } = await fetchCalendarToday(outcome.token, tz, toEvent)
  return legacy
}

/** Main-only variant for the meeting alert scheduler: includes attendeeList and privacy flag without exposing them to AgendaView IPC. */
export async function calendarTodayForAlert(tz: string): Promise<CalendarTodayResult> {
  // A refused account drops the cached day; a token that could not be fetched (offline) must not look like that.
  const outcome = await getGraphTokenOutcome(['Calendars.Read'])
  if (!outcome.ok) {
    if (outcome.reason === 'transient') return { ok: false, error: 'Calendar unavailable \u2014 try again.' }
    return { ok: false, needsConsent: true }
  }
  const { healthSignal: _healthSignal, ...result } = await fetchCalendarToday(outcome.token, tz, toAlertEvent)
  return result
}

export type CalendarConnectorResult = CalendarTodayResult & {
  healthSignal?: 'consent_required' | 'transient_failure' | 'operation_succeeded'
}

/** Connector-only variant keeps provider outcome metadata in main; the legacy renderer result remains unchanged. */
export async function calendarTodayForConnector(tz: string): Promise<CalendarConnectorResult> {
  let outcome: Awaited<ReturnType<typeof getGraphTokenOutcome>>
  try {
    outcome = await getGraphTokenOutcome(['Calendars.Read'])
  } catch {
    return { ok: false, error: 'Calendar unavailable — try again.', healthSignal: 'transient_failure' }
  }
  if (!outcome.ok) {
    if (outcome.reason === 'transient') {
      return { ok: false, error: 'Calendar unavailable — try again.', healthSignal: 'transient_failure' }
    }
    return { ok: false, needsConsent: true, healthSignal: 'consent_required' }
  }
  return fetchCalendarToday(outcome.token, tz)
}

/**
 * One calendar event with its sensitivity label, for the live coach only (main-side: the shared `CalendarEvent` is
 * unchanged). Times are epoch milliseconds. `attendeeOrgs` holds only the organisation part of each attendee's
 * address, never a full address or a name.
 */
export interface CalendarEventWithSensitivity {
  subject: string
  startMs: number
  endMs: number
  allDay: boolean
  sensitivity: string | null
  attendeeOrgs: string[]
  /**
   * The domain part of each attendee's address (for company intel, which looks at external domains only). Never a full
   * address or a name. Absent on a stand-in calendar.
   */
  attendeeDomains?: string[]
}

const PUBLIC_MAIL_ORGS = new Set(['gmail', 'googlemail', 'outlook', 'hotmail', 'live', 'yahoo', 'icloud', 'me', 'msn'])
/** Every read asks for the last two: an event that was cancelled or declined is no meeting, wherever a day is shown. */
const EVENT_SELECT =
  'subject,start,end,location,isAllDay,onlineMeeting,attendees,sensitivity,isCancelled,responseStatus'

/** Second-level endings under a country code (`acme.com.br`, `acme.co.uk`): the company is one label further left. */
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'ac', 'edu'])

/** The organisation part of an address: `ann@mail.acme.com` gives `acme`; a public mail provider gives nothing. */
export function orgOfAddress(address: unknown): string | null {
  if (typeof address !== 'string') return null
  const domain = address.split('@')[1]?.toLowerCase()
  const labels = domain?.split('.') ?? []
  const twoPart = labels.length >= 2 && labels[labels.length - 1].length === 2 && SECOND_LEVEL.has(labels.at(-2)!)
  const org = labels.at(twoPart ? -3 : -2) ?? null
  return org && !isConsumerMailDomain(domain ?? '') && !PUBLIC_MAIL_ORGS.has(org) ? org : null
}

/** The distinct domains of the attendees' addresses, at most 30. */
function domainsOf(attendees: unknown): string[] {
  if (!Array.isArray(attendees)) return []
  const out = new Set<string>()
  for (const a of attendees as { emailAddress?: { address?: unknown } }[]) {
    const address = a?.emailAddress?.address
    const domain = typeof address === 'string' ? address.split('@')[1]?.trim().toLowerCase() : undefined
    if (domain && domain.length <= 120) out.add(domain)
  }
  return [...out].slice(0, 30)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toEventWithSensitivity(ev: any): CalendarEventWithSensitivity {
  const orgs = Array.isArray(ev?.attendees)
    ? ev.attendees.map((a: { emailAddress?: { address?: unknown } }) => orgOfAddress(a?.emailAddress?.address))
    : []
  return {
    subject: typeof ev?.subject === 'string' && ev.subject ? ev.subject : '(no subject)',
    startMs: Date.parse(`${ev?.start?.dateTime ?? ''}Z`),
    endMs: Date.parse(`${ev?.end?.dateTime ?? ''}Z`),
    allDay: !!ev?.isAllDay,
    sensitivity: typeof ev?.sensitivity === 'string' ? ev.sensitivity : null,
    attendeeOrgs: [...new Set<string>(orgs.filter((o: string | null): o is string => o !== null))],
    attendeeDomains: domainsOf(ev?.attendees)
  }
}

/** A cancelled event, or one the owner declined, is not a meeting to prepare for. */
const isOffCalendar = (ev: unknown): boolean => {
  const e = ev as { isCancelled?: unknown; responseStatus?: { response?: unknown } } | null
  return e?.isCancelled === true || e?.responseStatus?.response === 'declined'
}

const COACH_HORIZON_MS = 24 * 60 * 60_000
const ACTIVE_ATTENDEES_PAST_MS = 15 * 60_000
const ACTIVE_ATTENDEES_FUTURE_MS = 20 * 60_000
const ATTENDEE_EVENT_SELECT = `${EVENT_SELECT},organizer`

export interface CalendarAttendeeEntry {
  name?: string
  email?: string
  type?: string
}

export interface CalendarEventWithAttendees {
  subject: string
  startMs: number
  endMs: number
  allDay: boolean
  isCancelled?: boolean
  response?: string
  sensitivity?: string | null
  location?: string
  online?: boolean
  attendees: CalendarAttendeeEntry[]
}

function parseGraphUtcMs(raw: unknown): number {
  if (typeof raw !== 'string' || !raw.trim()) return Number.NaN
  const s = raw.trim()
  return Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/i.test(s) ? s : `${s}Z`)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toEventWithAttendees(ev: any): CalendarEventWithAttendees {
  const attendees: CalendarAttendeeEntry[] = []
  const push = (
    entry:
      | { emailAddress?: { name?: unknown; address?: unknown }; type?: unknown; status?: { response?: unknown } }
      | null
      | undefined,
    forcedType?: string
  ) => {
    if (!entry?.emailAddress) return
    if (
      !forcedType &&
      typeof entry.status?.response === 'string' &&
      entry.status.response.toLowerCase() === 'declined'
    ) {
      return
    }
    const name = typeof entry.emailAddress.name === 'string' ? entry.emailAddress.name : undefined
    const email = typeof entry.emailAddress.address === 'string' ? entry.emailAddress.address : undefined
    const type = forcedType ?? (typeof entry.type === 'string' ? entry.type.toLowerCase() : undefined)
    if (name || email)
      attendees.push({ ...(name ? { name } : {}), ...(email ? { email } : {}), ...(type ? { type } : {}) })
  }
  if (ev?.organizer) push(ev.organizer, 'organizer')
  if (Array.isArray(ev?.attendees)) {
    for (const a of ev.attendees) push(a)
  }
  const location =
    typeof ev?.location?.displayName === 'string' && ev.location.displayName.trim()
      ? ev.location.displayName.trim()
      : undefined
  return {
    subject: typeof ev?.subject === 'string' && ev.subject ? ev.subject : '(no subject)',
    startMs: parseGraphUtcMs(ev?.start?.dateTime),
    endMs: parseGraphUtcMs(ev?.end?.dateTime),
    allDay: !!ev?.isAllDay,
    ...(ev?.isCancelled === true ? { isCancelled: true } : {}),
    ...(typeof ev?.responseStatus?.response === 'string' ? { response: ev.responseStatus.response.toLowerCase() } : {}),
    ...(typeof ev?.sensitivity === 'string' ? { sensitivity: ev.sensitivity.toLowerCase() } : {}),
    ...(location ? { location } : {}),
    ...(ev?.onlineMeeting?.joinUrl ? { online: true } : {}),
    attendees
  }
}

const HISTORY_LOOKBACK_DAYS_DEFAULT = 90
const HISTORY_LOOKBACK_DAYS_MAX = 180
const HISTORY_EVENTS_MAX = 150

/** The events of the calendar, and the time for which they are all it holds: from `since` until `until`. */
export interface CalendarHistory {
  events: CalendarEventWithAttendees[]
  since: number
  until: number
}

/**
 * Main-only read of past + today's Outlook / M365 calendar events (attendee names, emails, start/end timestamps) to
 * populate Mantu Intelligence's encrypted past agenda memory. A cancelled, declined, private or confidential event comes
 * along with its flag, because the memory has to drop it if it knows it. Never logs event bodies or PII.
 */
export async function calendarPastHistoryForBrain(
  nowMs: number,
  lookbackDays = HISTORY_LOOKBACK_DAYS_DEFAULT
): Promise<CalendarHistory | null> {
  const token = await getGraphToken(['Calendars.Read'])
  if (!token) return null
  try {
    const days = Math.max(1, Math.min(HISTORY_LOOKBACK_DAYS_MAX, Math.floor(lookbackDays)))
    const from = nowMs - days * 24 * 60 * 60_000
    const until = nowMs + COACH_HORIZON_MS
    const [start, end] = [from, until].map((ms) => encodeURIComponent(new Date(ms).toISOString()))
    const url =
      `${GRAPH}/me/calendarView?startDateTime=${start}&endDateTime=${end}` +
      `&$select=${ATTENDEE_EVENT_SELECT}&$orderby=start/dateTime%20desc&$top=${HISTORY_EVENTS_MAX}`
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="UTC"' },
      signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS)
    })
    if (!res.ok) return null
    const data = (await res.json()) as { value?: unknown[]; '@odata.nextLink'?: unknown }
    if (!Array.isArray(data.value)) return null
    const events = data.value
      .map(toEventWithAttendees)
      .filter((e) => Number.isFinite(e.startMs) && Number.isFinite(e.endMs))
    auditLog('calendar.read', { count: events.length, scope: 'history' })
    // The newest come first. When there are more than one answer takes, it is complete only after its oldest one, and that
    // one may have begun before the time that was asked for.
    const cut = data.value.length >= HISTORY_EVENTS_MAX || !!data['@odata.nextLink']
    return { events, since: cut ? Math.max(from, Math.min(...events.map((e) => e.startMs)) + 1) : from, until }
  } catch {
    return null
  }
}

/**
 * Main-only read of events overlapping [now - 15 min, now + 20 min] with attendee names/emails
 * for live speaker attribution. Never logged; returns null when unavailable.
 */
export async function calendarActiveAttendees(nowMs: number): Promise<CalendarEventWithAttendees[] | null> {
  const token = await getGraphToken(['Calendars.Read'])
  if (!token) return null
  try {
    const start = new Date(nowMs - ACTIVE_ATTENDEES_PAST_MS).toISOString()
    const end = new Date(nowMs + ACTIVE_ATTENDEES_FUTURE_MS).toISOString()
    const url =
      `${GRAPH}/me/calendarView?startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}` +
      `&$select=${ATTENDEE_EVENT_SELECT}&$orderby=start/dateTime&$top=15`
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="UTC"' },
      signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS)
    })
    if (!res.ok) return null
    const data = (await res.json()) as { value?: unknown[] }
    const events = Array.isArray(data.value)
      ? data.value.filter((ev) => !isOffCalendar(ev)).map(toEventWithAttendees)
      : []
    auditLog('calendar.read', { count: events.length })
    return events.filter((e) => Number.isFinite(e.startMs) && Number.isFinite(e.endMs))
  } catch {
    return null
  }
}

/**
 * The next day of events from `nowMs`, with their sensitivity, for the pre-call brief. Read-only, same token and
 * timeout as the agenda. Times are asked for in UTC so the naive values Graph returns parse without a zone table.
 * An unreadable calendar is `null`: no events, never a guess.
 */
export async function calendarUpcomingForCoach(nowMs: number): Promise<CalendarEventWithSensitivity[] | null> {
  const token = await getGraphToken(['Calendars.Read'])
  if (!token) return null
  try {
    const start = new Date(nowMs).toISOString()
    const end = new Date(nowMs + COACH_HORIZON_MS).toISOString()
    const url =
      `${GRAPH}/me/calendarView?startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}` +
      `&$select=${EVENT_SELECT}&$orderby=start/dateTime&$top=25`
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="UTC"' },
      signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS)
    })
    if (!res.ok) return null
    const data = (await res.json()) as { value?: unknown[] }
    const events = Array.isArray(data.value)
      ? data.value.filter((ev) => !isOffCalendar(ev)).map(toEventWithSensitivity)
      : []
    auditLog('calendar.read', { count: events.length }) // metadata only: never the event bodies
    return events.filter((e) => Number.isFinite(e.startMs) && Number.isFinite(e.endMs))
  } catch {
    return null
  }
}

async function fetchCalendarToday(
  token: string,
  tz: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mapper: (ev: any) => CalendarEvent = toEvent
): Promise<CalendarConnectorResult> {
  const zone = safeTimeZone(tz)

  try {
    const { start, end } = todayBounds(zone)
    let url: string | null =
      `${GRAPH}/me/calendarView?startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}` +
      `&$select=${EVENT_SELECT}&$orderby=start/dateTime&$top=25`
    const rows: unknown[] = []
    for (let page = 0; url && page < MAX_DAY_PAGES; page++) {
      const res: Response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, Prefer: `outlook.timezone="${zone}"` },
        signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS)
      })
      if (res.status === 401 || res.status === 403) {
        return { ok: false, needsConsent: true, healthSignal: 'consent_required' }
      }
      if (!res.ok) {
        return {
          ok: false,
          error: 'Calendar unavailable \u2014 try again.',
          ...(res.status >= 500 ? { healthSignal: 'transient_failure' as const } : {})
        }
      }
      const data = (await res.json()) as { value?: unknown[]; '@odata.nextLink'?: unknown }
      if (Array.isArray(data.value)) rows.push(...data.value)
      const next = data['@odata.nextLink']
      // The token goes to Graph only, whatever the page says.
      url = typeof next === 'string' && next.startsWith(`${GRAPH}/`) ? next : null
    }
    if (url) mainLog.warn(`[calendar] day cut after ${MAX_DAY_PAGES} pages: later meetings are not seen`)
    const events = rows.filter((ev) => !isOffCalendar(ev)).map(mapper)
    auditLog('calendar.read', { count: events.length }) // metadata only — never the event bodies
    return { ok: true, events, healthSignal: 'operation_succeeded' }
  } catch {
    return { ok: false, error: 'Calendar unavailable — try again.', healthSignal: 'transient_failure' }
  }
}
