/**
 * Active calendar meeting attendee context for live speaker attribution.
 *
 * Reads the calendar meeting that is running, or about to start, filters out cancelled, declined and all-day events,
 * rooms, bots, resources and the operator's own identity,
 * enriches email-only attendees from Brain person names, and seeds speaker-from-screen (`setScreenUserName`
 * and `setScreenPeople`) plus live 1-on-1 single-attendee attribution.
 */
import { cleanRosterDisplayName, canonicalRosterName } from '@shared/speaker-attribution/roster-names'
import { isReservedSpeakerName } from '@shared/speaker-names'
import { isAnonymousSpeakerName } from '@shared/speaker-screen-names'
import { authStatus } from '../../auth'
import { agendaEventId } from '../../brain/agenda-match'
import { loadEntityDisplayNames } from '../../brain/store'
import { calendarActiveAttendees, type CalendarAttendeeEntry, type CalendarEventWithAttendees } from '../../calendar'
import { AUTOSTART_EARLY_MS } from '../../calendar/meeting-autostart'
import {
  onRecordingEnded,
  pinRecordingInvite,
  recordingInvite,
  recordingInviteEpoch,
  recordingMeetingStart
} from '../../recording-invite'
import { getSettings } from '../../store'
import { setScreenPeople, setScreenUserName } from '../speaker-from-screen'
import {
  clearActiveMeetingState,
  getActiveMeetingContext,
  normalizeAttendeeDisplayName,
  setActiveMeetingContext,
  type ActiveMeetingAttendeesSnapshot
} from './active-meeting-state'

export {
  activeSingleAttendeeName,
  getActiveMeetingContext,
  normalizeAttendeeDisplayName,
  resolveSingleAttendeeForLiveCluster,
  setActiveMeetingContext,
  type ActiveMeetingAttendeesSnapshot
} from './active-meeting-state'

/** People join a little early: with nothing running, a meeting starting this soon counts. */
export const ACTIVE_MEETING_LEAD_MS = 5 * 60_000
const CACHE_TTL_MS = 30_000

export interface RefreshActiveMeetingAttendeesDeps {
  now?: () => number
  force?: boolean
  fetchCalendarEvents?: (nowMs: number) => Promise<CalendarEventWithAttendees[] | null>
  readAuth?: () => { email?: string; name?: string }
  readProfileName?: () => string | undefined
  readBrainNames?: () => Promise<string[]>
  applyScreenUserName?: (name: string) => void
  applyScreenPeople?: (names: readonly string[]) => void
}

const RESOURCE_EMAIL_DOMAINS = ['resource.calendar.google.com', 'group.calendar.google.com', 'calendar.google.com']

const RESOURCE_LOCAL_TOKENS = new Set([
  'noreply',
  'no-reply',
  'donotreply',
  'do-not-reply',
  'calendar',
  'confroom',
  'conference',
  'meetingroom',
  'meeting-room',
  'room',
  'rooms',
  'boardroom',
  'huddle',
  'projector',
  'zoomroom',
  'teamsroom',
  'bot',
  'notetaker',
  'note-taker',
  'recorder',
  'assistant',
  'mailer-daemon',
  'postmaster',
  'notifications',
  'notification',
  'alerts',
  'system',
  'support',
  'helpdesk',
  'admin',
  'info'
])

let lastFetchedAt = 0

export function clearActiveMeetingContext(): void {
  clearActiveMeetingState()
  lastFetchedAt = 0
}

// Nothing later (the next recording's first seconds, an import) may inherit the finished meeting.
onRecordingEnded((meeting) => {
  if (meeting !== null) clearActiveMeetingContext()
})

function normalizeEmail(raw: string | undefined): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : ''
}

function isResourceEmail(email: string): boolean {
  if (!email || !email.includes('@')) return false
  const [local, domain] = email.split('@')
  if (!local || !domain) return true
  if (RESOURCE_EMAIL_DOMAINS.some((suffix) => domain === suffix || domain.endsWith(`.${suffix}`))) return true
  if (RESOURCE_LOCAL_TOKENS.has(local)) return true
  const parts = local.split(/[._+-]+/).filter(Boolean)
  if (parts.some((part) => RESOURCE_LOCAL_TOKENS.has(part))) return true
  if (/^(?:room|conf|mtg|bot)\d*$/i.test(local)) return true
  return false
}

function titleCaseToken(token: string): string {
  if (!token) return ''
  return token
    .split('-')
    .map((part) => (part ? `${part[0]!.toUpperCase()}${part.slice(1).toLowerCase()}` : ''))
    .join('-')
}

function nameTokens(raw: string): string[] {
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z\s'-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
}

function matchBrainPersonByEmail(email: string, brainPeople: readonly string[]): string | null {
  const local = email.split('@')[0]?.trim().toLowerCase() ?? ''
  if (!local || brainPeople.length === 0) return null
  const emailParts = local
    .split(/[._-]+/)
    .map((part) => part.replace(/\d+$/, ''))
    .filter((part) => /^[a-z]{1,}$/.test(part))
  if (emailParts.length < 2) return null

  const hits: string[] = []
  for (const person of brainPeople) {
    const cleaned = cleanRosterDisplayName(person)
    if (!cleaned || isAnonymousSpeakerName(cleaned)) continue
    const parts = nameTokens(cleaned)
    if (parts.length < 2) continue
    const first = parts[0]!
    const last = parts[parts.length - 1]!
    const emailFirst = emailParts[0]!
    const emailLast = emailParts[emailParts.length - 1]!
    const fullMatch = emailFirst === first && emailLast === last
    const initialLastMatch = emailFirst.length === 1 && first.startsWith(emailFirst) && emailLast === last
    if (fullMatch || initialLastMatch) hits.push(cleaned)
  }
  return hits.length === 1 ? hits[0]! : null
}

/** Derive "First Last" from `first.last@company.com` when no display name or Brain match exists. */
export function nameFromEmailAddress(email: string): string | null {
  const normalized = normalizeEmail(email)
  if (!normalized || isResourceEmail(normalized)) return null
  const local = normalized.split('@')[0] ?? ''
  const rawParts = local
    .split(/[._-]+/)
    .map((part) => part.replace(/\d+$/, ''))
    .filter(Boolean)
  if (rawParts.length < 2 || rawParts.length > 4) return null
  if (rawParts.some((part) => part.length < 2 || !/^[a-z]+$/i.test(part))) return null
  if (rawParts.some((part) => RESOURCE_LOCAL_TOKENS.has(part.toLowerCase()))) return null
  const candidate = rawParts.map(titleCaseToken).join(' ')
  return normalizeAttendeeDisplayName(candidate)
}

/** Resolve one calendar attendee into a clean human display name, or null for rooms/bots/invalid entries. */
export function resolveAttendeeName(entry: CalendarAttendeeEntry, brainPeople: readonly string[] = []): string | null {
  if (entry.type === 'resource') return null
  const email = normalizeEmail(entry.email)
  if (email && isResourceEmail(email)) return null

  const display = typeof entry.name === 'string' ? normalizeAttendeeDisplayName(entry.name) : null
  if (display) {
    const canonical = canonicalRosterName(display, brainPeople)
    if (canonical && !isAnonymousSpeakerName(canonical) && !isReservedSpeakerName(canonical)) return canonical
    return display
  }
  if (email) {
    const fromBrain = matchBrainPersonByEmail(email, brainPeople)
    if (fromBrain) return fromBrain
    return nameFromEmailAddress(email)
  }
  return null
}

function samePersonName(left: string | null, right: string | null): boolean {
  if (!left || !right) return false
  const a = nameTokens(left)
  const b = nameTokens(right)
  if (a.length === 0 || b.length === 0) return false
  if (a.join(' ') === b.join(' ')) return true
  return a.length >= 2 && b.length >= 2 && a[0] === b[0] && a[a.length - 1] === b[b.length - 1]
}

function resolveOtherAttendeesForEvent(
  event: CalendarEventWithAttendees,
  opEmail: string,
  normalizedOpNames: readonly string[],
  brainPeople: readonly string[]
): string[] {
  const attendees: string[] = []
  const seen = new Set<string>()
  for (const entry of event.attendees) {
    const email = normalizeEmail(entry.email)
    if (opEmail && email && email === opEmail) continue
    const resolved = resolveAttendeeName(entry, brainPeople)
    if (!resolved) continue
    if (normalizedOpNames.some((opName) => samePersonName(resolved, opName))) continue
    const key = resolved.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    attendees.push(resolved)
  }
  return attendees
}

const isHeld = (ev: CalendarEventWithAttendees): boolean =>
  !ev.allDay &&
  !ev.isCancelled &&
  ev.response !== 'declined' &&
  Number.isFinite(ev.startMs) &&
  Number.isFinite(ev.endMs) &&
  ev.endMs > ev.startMs

const isNear = (ev: CalendarEventWithAttendees, nowMs: number): boolean =>
  ev.startMs > nowMs && ev.startMs - nowMs <= ACTIVE_MEETING_LEAD_MS

/**
 * The one meeting that can name what is said now, or null: a wrong name is worse than none. A running meeting beats
 * one that has not started, a meeting that ended never counts, and two with other people name nobody. A meeting in
 * its last seconds counts as ended: auto record starts the next one that early.
 */
export function selectActiveCalendarMeeting(
  events: readonly CalendarEventWithAttendees[],
  nowMs: number,
  hasOtherAttendees?: (ev: CalendarEventWithAttendees) => boolean
): CalendarEventWithAttendees | null {
  const timed = events.filter(isHeld)
  const running = timed.filter((ev) => ev.startMs <= nowMs && nowMs < ev.endMs - AUTOSTART_EARLY_MS)
  const counting = running.length ? running : timed.filter((ev) => isNear(ev, nowMs))

  const otherCheck =
    hasOtherAttendees ??
    ((ev: CalendarEventWithAttendees) =>
      ev.attendees.some((entry) => entry.type !== 'organizer' && entry.type !== 'resource') || ev.attendees.length > 1)
  const withOthers = counting.filter(otherCheck)
  const pool = withOthers.length ? withOthers : counting
  return pool.length === 1 ? pool[0]! : null
}

interface ExtractAttendeesInput {
  events: readonly CalendarEventWithAttendees[]
  nowMs: number
  operatorEmail?: string | null
  operatorNames?: readonly (string | null | undefined)[]
  brainPeople?: readonly string[]
}

export function extractMeetingAttendees(input: ExtractAttendeesInput): ActiveMeetingAttendeesSnapshot {
  return chooseMeeting(input).snapshot
}

/** The chosen event and its people come from one choice, so a title and its names never disagree. `sure` is false when
 *  the next meeting begins within minutes: what is recorded now may already be that one. */
function chooseMeeting(input: ExtractAttendeesInput): {
  event: CalendarEventWithAttendees | null
  sure: boolean
  snapshot: ActiveMeetingAttendeesSnapshot
} {
  const brainPeople = input.brainPeople ?? []
  const opEmail = normalizeEmail(input.operatorEmail ?? undefined)
  const normalizedOpNames = (input.operatorNames ?? [])
    .map((name) => (typeof name === 'string' ? normalizeAttendeeDisplayName(name) : null))
    .filter((name): name is string => Boolean(name))
  const operatorName = normalizedOpNames[0] ?? null

  const cache = new Map<CalendarEventWithAttendees, string[]>()
  const othersOf = (ev: CalendarEventWithAttendees): string[] => {
    let list = cache.get(ev)
    if (!list) {
      list = resolveOtherAttendeesForEvent(ev, opEmail, normalizedOpNames, brainPeople)
      cache.set(ev, list)
    }
    return list
  }

  const active = selectActiveCalendarMeeting(input.events, input.nowMs, (ev) => othersOf(ev).length > 0)
  const next = input.events.filter((ev) => ev !== active && isHeld(ev) && isNear(ev, input.nowMs))
  return {
    event: active,
    sure: next.every((ev) => othersOf(ev).length === 0),
    snapshot: { operatorName, attendees: active ? othersOf(active) : [] }
  }
}

function mergeScreenPeople(attendees: readonly string[], brainPeople: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of [...attendees, ...brainPeople]) {
    const name = typeof raw === 'string' ? raw.trim() : ''
    if (!name || isAnonymousSpeakerName(name)) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(name)
  }
  return out
}

export async function refreshActiveMeetingAttendees(
  deps: RefreshActiveMeetingAttendeesDeps = {}
): Promise<ActiveMeetingAttendeesSnapshot> {
  const now = deps.now ?? Date.now
  // While recording, the calendar is read as of the start and the answer is kept: a late or repeated read
  // must not move the recording to the next meeting.
  const meeting = recordingMeetingStart()
  if (meeting !== null) {
    const pinned = recordingInvite(meeting)
    if (pinned) {
      setActiveMeetingContext(pinned)
      return getActiveMeetingContext()
    }
    // What was live before this recording is not evidence about it.
    clearActiveMeetingState()
  }
  const epoch = recordingInviteEpoch()
  const nowMs = meeting ?? now()
  const useDefaultCache = !deps.fetchCalendarEvents && !deps.readAuth && !deps.readProfileName && !deps.readBrainNames
  if (useDefaultCache && meeting === null && !deps.force && lastFetchedAt > 0 && nowMs - lastFetchedAt < CACHE_TTL_MS) {
    return getActiveMeetingContext()
  }

  const readAuth = deps.readAuth ?? authStatus
  const readProfileName =
    deps.readProfileName ??
    (() => {
      const settings = getSettings() as { profile?: { name?: string }; userProfile?: { name?: string } }
      return settings.profile?.name || settings.userProfile?.name
    })
  const readBrainNames =
    deps.readBrainNames ??
    (async () => {
      try {
        const res = await loadEntityDisplayNames(getSettings())
        return Array.isArray(res?.names) ? res.names : []
      } catch {
        return []
      }
    })
  const fetchEvents = deps.fetchCalendarEvents ?? calendarActiveAttendees
  const applyUserName = deps.applyScreenUserName ?? setScreenUserName
  const applyPeople = deps.applyScreenPeople ?? setScreenPeople

  let auth: { email?: string; name?: string } = {}
  try {
    auth = readAuth() ?? {}
  } catch {
    auth = {}
  }
  let profileName: string | undefined
  try {
    profileName = readProfileName()
  } catch {
    profileName = undefined
  }
  const [events, brainPeople] = await Promise.all([
    fetchEvents(nowMs).catch(() => null),
    readBrainNames().catch(() => [])
  ])

  const {
    event,
    sure,
    snapshot: extracted
  } = chooseMeeting({
    events: events ?? [],
    nowMs,
    operatorEmail: auth.email,
    operatorNames: [profileName, auth.name],
    brainPeople
  })
  // A sign-out or erasure while the calendar answered: nothing from that answer is kept.
  if (recordingInviteEpoch() !== epoch) return getActiveMeetingContext()
  // A block nobody else is in, with no call link, is not a meeting: its title would name an unplanned call wrongly.
  const booked = event && (extracted.attendees.length > 0 || event.online) ? event : null
  if (meeting !== null && events)
    pinRecordingInvite(meeting, {
      ...extracted,
      subject: booked?.subject ?? null,
      ...(booked && sure ? { event: { id: agendaEventId(booked), data: booked } } : {})
    })
  // A recording that started or ended while this read was out owns the live context now.
  if (recordingMeetingStart() !== meeting) return getActiveMeetingContext()
  setActiveMeetingContext(extracted)
  if (useDefaultCache) lastFetchedAt = nowMs

  if (extracted.operatorName) applyUserName(extracted.operatorName)
  const mergedPeople = mergeScreenPeople(extracted.attendees, brainPeople)
  if (mergedPeople.length > 0) applyPeople(mergedPeople)

  return getActiveMeetingContext()
}
