/**
 * Today's Outlook / Microsoft 365 agenda, read-only, via Microsoft Graph.
 *
 * Uses the Graph access token obtained at Azure-AD sign-in (getGraphToken → acquireTokenSilent over the
 * encrypted MSAL cache). Read-only (Calendars.Read). The token never leaves the main process and is never
 * logged. When there's no token (SSO unconfigured, signed out, or consent not yet granted) we return
 * needsConsent so the UI can offer a one-click connect (re-runs sign-in) instead of erroring.
 */
import { authSessionGeneration, getGraphToken, getGraphTokenOutcome, requireAuth } from './auth'
import { auditLog } from './logger'
import { getSettings } from './store'
import { registerAsrVocabularyProvider } from './asr-vocabulary'
import {
  clearCalendarVocabulary,
  configureCalendarVocabulary,
  installCalendarVocabularyProvider,
  updateCalendarVocabulary
} from './features/calendar/calendar-vocabulary'
import type { CalendarEvent, CalendarTodayResult } from '@shared/ipc'
import { safeHref } from '@shared/safe-url'

const GRAPH = 'https://graph.microsoft.com/v1.0'

// Nothing above this call has a deadline — the IPC handler, preload and AgendaView all just await — and a
// proxy or captive portal that completes the handshake then drops the socket would otherwise ride undici's
// 300 s default, leaving the tray panel on "Loading agenda…" for five minutes. Same bound as every other
// outbound call in main (license.ts's ACTIVATE_TIMEOUT_MS); Graph answers a 25-event calendarView in ~1 s.
const GRAPH_TIMEOUT_MS = 10_000
let calendarVocabularyInstalled = false
let vocabularyToken: string | null = null
let vocabularyOwner: string | null = null

/** Signed-in auth generation, or null when signed out or the generation cannot be read. */
function vocabularyOwnerKey(): string | null {
  if (typeof requireAuth !== 'function' || requireAuth() !== true) return null
  if (typeof authSessionGeneration !== 'function') return null
  try {
    const generation = authSessionGeneration()
    return typeof generation === 'number' && Number.isFinite(generation) ? String(generation) : null
  } catch {
    return null
  }
}

/** Bind the in-memory attendee list. A read while signed out clears it before returning. */
function bindCalendarVocabulary(): void {
  configureCalendarVocabulary({
    requireAuth: () => typeof requireAuth === 'function' && requireAuth() === true,
    getSettings: () => {
      try {
        return getSettings()
      } catch {
        return { asrEntityBias: false }
      }
    },
    now: () => Date.now(),
    accountKey: () => {
      const key = vocabularyOwnerKey()
      if (key === null) throw new Error('calendar account unavailable')
      return key
    }
  })
  if (calendarVocabularyInstalled) return
  calendarVocabularyInstalled = true
  installCalendarVocabularyProvider((id, provider) => {
    registerAsrVocabularyProvider(id, {
      getTerms: () => {
        const signedIn = typeof requireAuth === 'function' && requireAuth() === true
        noteCalendarAccess(signedIn ? vocabularyToken : null)
        return provider.getTerms()
      }
    })
  })
}

/**
 * `zone` is set only for Today, whose Graph clocks are civil time in that zone.
 * Coach omits it so offset-less clocks stay on the UTC parse.
 */
function publishCalendarVocabulary(events: unknown, zone?: string): void {
  if (!Array.isArray(events)) return
  try {
    bindCalendarVocabulary()
    const payload = zone === undefined ? events : events.map((event) => withZoneBounds(event, zone))
    updateCalendarVocabulary(payload, Date.now())
  } catch {
    /* attendee names are optional; the agenda must still return */
  }
}

export function resetCalendarSession(): void {
  vocabularyToken = null
  vocabularyOwner = null
  clearCalendarVocabulary()
}

/** Drop attendee names when Graph access is missing, the token changes, or the account changes. */
function noteCalendarAccess(token: string | null): void {
  const owner = vocabularyOwnerKey()
  if (token === null || owner === null) {
    resetCalendarSession()
    return
  }
  if (token === vocabularyToken && owner === vocabularyOwner) return
  vocabularyToken = token
  vocabularyOwner = owner
  clearCalendarVocabulary()
}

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

const CLOCK_HAS_OFFSET = /[zZ]$|[+-]\d{2}:?\d{2}$/

/** Epoch of a Graph clock. An offset or Z is absolute. A bare clock is civil time in `zone`. */
function wallClockToEpochMs(dateTime: unknown, zone: string): number {
  if (typeof dateTime !== 'string') return Number.NaN
  const trimmed = dateTime.trim()
  if (!trimmed) return Number.NaN
  if (CLOCK_HAS_OFFSET.test(trimmed)) return Date.parse(trimmed)
  const wall = Date.parse(`${trimmed}Z`)
  if (!Number.isFinite(wall)) return Number.NaN
  const approx = wall - zoneOffsetMs(zone, new Date(wall))
  return wall - zoneOffsetMs(zone, new Date(approx))
}

function dateTimeOf(value: unknown): unknown {
  if (!value || typeof value !== 'object') return undefined
  return (value as { dateTime?: unknown }).dateTime
}

/** Vocabulary copy with epoch bounds. The agenda object is left unchanged. */
function withZoneBounds(event: unknown, zone: string): unknown {
  if (!event || typeof event !== 'object') return event
  const record = event as Record<string, unknown>
  const startMs = wallClockToEpochMs(dateTimeOf(record.start), zone)
  const endMs = wallClockToEpochMs(dateTimeOf(record.end), zone)
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return event
  return { ...record, startMs, endMs }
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

export async function calendarToday(tz: string): Promise<CalendarTodayResult> {
  // Legacy renderer path keeps the token-only contract (getGraphToken); health metadata is connector-only.
  const token = await getGraphToken(['Calendars.Read'])
  noteCalendarAccess(token)
  if (!token) return { ok: false, needsConsent: true }
  const { healthSignal: _healthSignal, ...legacy } = await fetchCalendarToday(token, tz)
  return legacy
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
    noteCalendarAccess(null)
    return { ok: false, needsConsent: true, healthSignal: 'consent_required' }
  }
  noteCalendarAccess(outcome.token)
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
const EVENT_SELECT = 'subject,start,end,location,isAllDay,onlineMeeting,attendees,sensitivity'
/** Agenda and coach both ask, so a cancelled or declined event never contributes attendee names. */
const COACH_EVENT_SELECT = `${EVENT_SELECT},isCancelled,responseStatus`

/** The organisation part of an address: `ann@mail.acme.com` gives `acme`; a public mail provider gives nothing. */
export function orgOfAddress(address: unknown): string | null {
  if (typeof address !== 'string') return null
  const domain = address.split('@')[1]?.toLowerCase()
  const labels = domain?.split('.') ?? []
  const org = labels.length >= 2 ? labels[labels.length - 2] : null
  return org && !PUBLIC_MAIL_ORGS.has(org) ? org : null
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

/**
 * The next day of events from `nowMs`, with their sensitivity, for the pre-call brief. Read-only, same token and
 * timeout as the agenda. Times are asked for in UTC so the naive values Graph returns parse without a zone table.
 * An unreadable calendar is `null`: no events, never a guess.
 */
export async function calendarUpcomingForCoach(nowMs: number): Promise<CalendarEventWithSensitivity[] | null> {
  const token = await getGraphToken(['Calendars.Read'])
  noteCalendarAccess(token)
  if (!token) return null
  try {
    const start = new Date(nowMs).toISOString()
    const end = new Date(nowMs + COACH_HORIZON_MS).toISOString()
    const url =
      `${GRAPH}/me/calendarView?startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}` +
      `&$select=${COACH_EVENT_SELECT}&$orderby=start/dateTime&$top=25`
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="UTC"' },
      signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS)
    })
    if (!res.ok) return null
    const data = (await res.json()) as { value?: unknown[] }
    publishCalendarVocabulary(data.value)
    const events = Array.isArray(data.value)
      ? data.value.filter((ev) => !isOffCalendar(ev)).map(toEventWithSensitivity)
      : []
    auditLog('calendar.read', { count: events.length }) // metadata only: never the event bodies
    return events.filter((e) => Number.isFinite(e.startMs) && Number.isFinite(e.endMs))
  } catch {
    return null
  }
}

async function fetchCalendarToday(token: string, tz: string): Promise<CalendarConnectorResult> {
  const zone = safeTimeZone(tz)

  try {
    const { start, end } = todayBounds(zone)
    const url =
      `${GRAPH}/me/calendarView?startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}` +
      `&$select=${COACH_EVENT_SELECT}&$orderby=start/dateTime&$top=25`
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Prefer: `outlook.timezone="${zone}"` },
      signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS)
    })
    if (res.status === 401 || res.status === 403) {
      return { ok: false, needsConsent: true, healthSignal: 'consent_required' }
    }
    if (!res.ok) {
      return {
        ok: false,
        error: 'Calendar unavailable — try again.',
        ...(res.status >= 500 ? { healthSignal: 'transient_failure' as const } : {})
      }
    }
    const data = (await res.json()) as { value?: unknown[] }
    publishCalendarVocabulary(data.value, zone)
    const events = Array.isArray(data.value) ? data.value.map(toEvent) : []
    auditLog('calendar.read', { count: events.length }) // metadata only — never the event bodies
    return { ok: true, events, healthSignal: 'operation_succeeded' }
  } catch {
    return { ok: false, error: 'Calendar unavailable — try again.', healthSignal: 'transient_failure' }
  }
}
