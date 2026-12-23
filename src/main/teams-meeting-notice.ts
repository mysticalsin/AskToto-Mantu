import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import { COMMAND_CONFIRM_IPC } from '@shared/metis-command-contract'
import { detectConsentObjection, type ConsentNoticeLocale } from '@shared/recording-consent-notice'
import {
  TEAMS_NOTICE_LINES,
  TEAMS_NOTICE_TEXT,
  teamsConsentCardMessage,
  teamsConsentTextMessage,
  teamsNoticeCardMessage,
  teamsNoticeTextMessage,
  teamsStoppedCardMessage,
  teamsStoppedTextMessage
} from '@shared/teams-chat-notice'
import { getGraphToken } from './auth'
import { writeJsonAtomic } from './features/connectors/account-store'
import { auditLog, mainLog } from './logger'
import { tryTeamsPresenceJoin } from './teams-meeting-presence'
import { openWindowTitles } from './open-window-titles'
import {
  type CalendarEventLite,
  type TeamsMeeting,
  calendarRowsShape,
  calendarRowsSummary,
  currentTeamsJoinUrls,
  currentTeamsMeetings,
  threadIdFromJoinUrl
} from './teams-notice-calendar'
import { meetingShownByCall } from './teams-notice-proof'
import {
  CHAIN_TIMEOUT_MS,
  EARLY_START_MS,
  TEAMS_NOTICE_LOGO_FILE,
  readTeamsNoticeLogo,
  teamsNoticeLogoPaths,
  teamsNoticeTextFallback
} from './teams-meeting-notice-assets'

export { TEAMS_NOTICE_LOGO_FILE, TEAMS_NOTICE_TEXT, teamsNoticeLogoPaths }
export { calendarRowsShape, calendarRowsSummary, threadIdFromJoinUrl }

/**
 * Teams chat notice. ON unless the user turns it off in Settings > Calendar (a message posted as the user is
 * sent only while that setting stays on). A calendar event alone never picks the chat: many recordings are calls
 * that are not in the calendar. When it is on and the running call's window shows a current Teams meeting of the
 * signed-in user, Métis posts the Métis logo and TEAMS_NOTICE_TEXT (shown in full next to the setting) in that
 * meeting's chat, as the user. The post token, the chat request, and any error line run only after one current
 * Teams meeting is confirmed. Nothing confirmed means no post token, no chat request, and no error line. If the
 * chat rejects the logo message for a reason other than missing permission, the same sentence is posted once as
 * plain text. Without that proof nothing is posted, the person is told to ask for consent another way, and for a
 * current meeting a button posts the notice on their say. Once per meeting chat for 7 days; a restart inside that window posts nothing. The record is a hash
 * of the chat id and the time.
 *
 * Sign-in grants Calendars.Read. The calendar read asks for that scope alone. A classic join URL carries the
 * thread id, and the post then asks for ChatMessage.Send alone. OnlineMeetings.Read is asked alone, and only
 * when that URL has no thread id. Every failure path returns an outcome and logs; nothing here may break or
 * delay Listen.
 */

const GRAPH = 'https://graph.microsoft.com/v1.0'
/** The scope sign-in already grants. A null result means no calendar read and no banner. */
const CALENDAR_SCOPES = ['Calendars.Read']
/** Requested after one thread id is known. Never bundled with the calendar scopes. */
const POST_SCOPES = ['ChatMessage.Send']
/** Short join links only. Requested alone when the URL has no thread id. */
const ONLINE_MEETING_SCOPES = ['OnlineMeetings.Read']

export type TeamsNoticeOutcome =
  | 'posted'
  | 'off'
  | 'already-told'
  | 'no-token'
  | 'no-teams-meeting'
  | 'two-meetings'
  | 'unproven'
  | 'stopped'
  | 'no-chat'
  | 'failed'

/** A line that stays until dismissed, with one button per meeting whose chat the person may choose. */
export interface TeamsNoticeExtra {
  sticky?: true
  offers?: string[]
  withdrawn?: true
}

export interface TeamsNoticeDeps {
  now: () => number
  getToken: (scopes: string[]) => Promise<string | null>
  fetch: typeof fetch
  log: (message: string) => void
  /** Shows the person the outcome as one line (the overlay's own notice line). */
  notify?: (line: string, extra?: TeamsNoticeExtra) => void
  /** Takes the waiting line back: the recording it spoke about is over. */
  withdraw?: () => void
  /** Open window titles, the evidence of which call is running. Unset or null proves nothing. */
  callTitles?: () => Promise<readonly string[] | null>
  /** Test seam: directory of the told-thread file. Production uses userData. */
  toldDir?: string
  /** Logo bytes. Production leaves this unset and reads the packaged PNG. */
  readLogo?: () => Promise<Buffer>
  /**
   * Calendar rows already in hand. When this is set, that array is the whole answer and Graph is not
   * read to decide whether a meeting is happening. Omit it to read the calendar.
   */
  knownEvents?: () => readonly CalendarEventLite[] | null | undefined
  /** Test seam: opt into the production bilingual consent payload with custom deps. */
  bilingualConsent?: boolean
  userLanguage?: string | null
  systemLocale?: string | null
  /** Test seam: called on a participant's objection. Production tells every window (IPC.consentObjection). */
  onObjection?: (locale: ConsentNoticeLocale, phrase: string) => void
}

/** The one Teams meeting on now (or within 10 minutes). Listen carries no link, so two at once means no guess. */
export function currentTeamsJoinUrl(events: readonly CalendarEventLite[], now: number): string | null {
  const urls = currentTeamsJoinUrls(events, now)
  return urls.length === 1 ? urls[0] : null
}

const defaultDeps: TeamsNoticeDeps = {
  now: () => Date.now(),
  getToken: async (scopes) => {
    try {
      return await getGraphToken(scopes)
    } catch {
      return null
    }
  },
  fetch: (input, init) => fetch(input, init),
  log: (message) => mainLog.info(message),
  callTitles: openWindowTitles,
  notify: (line, extra) => {
    // Static BrowserWindow: a dynamic import() throws under the bytecode build.
    try {
      for (const win of BrowserWindow.getAllWindows()) {
        if (win.isDestroyed()) continue
        win.webContents.send(COMMAND_CONFIRM_IPC.notice, { code: 'teams_notice', copy: line, ...extra })
      }
    } catch {
      // A display failure never changes the outcome.
    }
  }
}

defaultDeps.withdraw = () => defaultDeps.notify?.(TEAMS_NOTICE_LINES.stopped, { withdrawn: true })

const TOLD_FILE = 'teams-notice-told.json'
const TOLD_TTL_MS = 7 * 24 * 60 * 60 * 1000
const TOLD_CAP = 500
const TOLD_MAX_BYTES = 64 * 1024
const TOLD_HASH = /^[a-f0-9]{64}$/

interface ToldRow {
  id: string
  at: number
}

// sha256(thread id) to time, capped, and the hashes being told right now (two quick Listens).
const toldAt = new Map<string, number>()
const telling = new Set<string>()
// Listing a chat's messages needs Chat.Read; ChatMessage.Read is tried when Chat.Read is not granted.
const CHAT_READ_SCOPE_SETS = [['Chat.Read'], ['ChatMessage.Read']]
/** Reads the signed-in user's id so their own replies never count as an objection. Granted at sign-in. */
const ME_SCOPES = ['User.Read']
const OBJECTION_POLL_MS = 3_000
export const TEAMS_CONSENT_UNREADABLE_LINE =
  'Métis cannot read the Teams meeting chat, so objections there are not seen. Recording continues.'

interface ActiveTeamsConsentSession {
  threadId: string
  postedAtMs: number
  userLanguage: string | null
  systemLocale: string | null
  objectionTriggered: boolean
  /** The signed-in user's Graph id once read; undefined until tried, null when it could not be read. */
  meId?: string | null
  warned?: boolean
}

interface ChatMessageLite {
  messageType?: string
  createdDateTime?: string
  deletedDateTime?: string | null
  from?: { user?: { id?: string } | null } | null
  body?: { content?: string }
}

/** The first objection in `messages` from someone other than `meId`, sent at or after `since`. */
export function findTeamsObjection(
  messages: readonly ChatMessageLite[],
  meId: string | null | undefined,
  since: number
): { locale: ConsentNoticeLocale; phrase: string } | null {
  for (const msg of messages) {
    if (!msg || (msg.messageType ?? 'message') !== 'message' || msg.deletedDateTime) continue
    if (meId && msg.from?.user?.id === meId) continue
    const createdMs = msg.createdDateTime ? Date.parse(msg.createdDateTime) : Number.NaN
    if (Number.isFinite(createdMs) && createdMs < since - 2_000) continue
    const match = detectConsentObjection(stripHtmlTags(msg.body?.content ?? ''))
    if (match.objected && match.locale && match.matchedPhrase)
      return { locale: match.locale, phrase: match.matchedPhrase }
  }
  return null
}

let activeConsentSession: ActiveTeamsConsentSession | null = null
let objectionPollTimer: ReturnType<typeof setInterval> | null = null

function stripHtmlTags(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function broadcastConsentObjection(locale: ConsentNoticeLocale, phrase: string): void {
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue
      win.webContents.send(IPC.consentObjection, { locale, phrase, source: 'teams-chat' })
    }
  } catch {
    /* best effort */
  }
}

function clearObjectionPoll(): void {
  if (objectionPollTimer) {
    clearInterval(objectionPollTimer)
    objectionPollTimer = null
  }
}

// Moves at every Stop: work started for an earlier recording posts and watches nothing.
let run = 0
let offered: { run: number; meetings: TeamsMeeting[] } | null = null
/** Set while a line waits for the person. */
let takeBack: (() => void) | null = null

/** Listen stopped: nothing still in flight may post or start watching, and an offered button is spent. */
export function stopTeamsObjectionWatch(): void {
  run += 1
  offered = null
  clearObjectionPoll()
  try {
    takeBack?.()
  } catch {
    // A display failure never changes Stop.
  }
  takeBack = null
}

async function chatReadToken(deps: TeamsNoticeDeps): Promise<string | null> {
  for (const scopes of CHAT_READ_SCOPE_SETS) {
    const token = await deps.getToken(scopes)
    if (token) return token
  }
  return null
}

async function readMeId(deps: TeamsNoticeDeps): Promise<string | null> {
  try {
    const token = await deps.getToken(ME_SCOPES)
    if (!token) return null
    const res = await deps.fetch(`${GRAPH}/me?$select=id`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(CHAIN_TIMEOUT_MS)
    })
    if (!res.ok) return null
    const me = (await res.json()) as { id?: unknown }
    return typeof me.id === 'string' && me.id ? me.id : null
  } catch {
    return null
  }
}

/** Says once per watch that the chat cannot be read; recording continues. */
function warnUnreadable(session: ActiveTeamsConsentSession, deps: TeamsNoticeDeps, reason: string): void {
  if (session.warned) return
  session.warned = true
  deps.log(`[teams-notice] consent-unreadable:${reason}`)
  try {
    deps.notify?.(TEAMS_CONSENT_UNREADABLE_LINE)
  } catch {
    // A display failure never changes recording.
  }
}

function startTeamsObjectionWatch(session: ActiveTeamsConsentSession, deps: TeamsNoticeDeps): void {
  clearObjectionPoll()
  activeConsentSession = session
  let inFlight = false
  const poll = async (): Promise<void> => {
    if (inFlight) return
    if (activeConsentSession !== session || session.objectionTriggered) return
    inFlight = true
    try {
      if (session.meId === undefined) session.meId = await readMeId(deps)
      const token = await chatReadToken(deps)
      if (!token) {
        warnUnreadable(session, deps, 'no_token')
        return
      }
      const res = await deps.fetch(`${GRAPH}/chats/${encodeURIComponent(session.threadId)}/messages?$top=50`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(CHAIN_TIMEOUT_MS)
      })
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) warnUnreadable(session, deps, `http_${res.status}`)
        return
      }
      const data = (await res.json()) as { value?: ChatMessageLite[] }
      const found = findTeamsObjection(data.value ?? [], session.meId, session.postedAtMs)
      if (!found || activeConsentSession !== session || session.objectionTriggered) return
      session.objectionTriggered = true
      clearObjectionPoll()
      deps.log(`[teams-notice] consent objection detected (${found.locale})`) // locale only, never content
      ;(deps.onObjection ?? broadcastConsentObjection)(found.locale, found.phrase)
    } catch {
      /* transient poll errors never interrupt recording */
    } finally {
      inFlight = false
    }
  }
  void poll()
  objectionPollTimer = setInterval(() => {
    void poll()
  }, OBJECTION_POLL_MS)
}

/**
 * Post the bilingual recording-stopped notification to the active Teams meeting chat.
 * Must be called ONLY after recording has successfully stopped.
 */
export async function postTeamsRecordingStoppedNotice(
  userLanguage?: string | null,
  deps: TeamsNoticeDeps = defaultDeps
): Promise<'posted' | 'no-session' | 'no-token' | 'failed'> {
  clearObjectionPoll()
  const session = activeConsentSession
  activeConsentSession = null
  if (!session) return 'no-session'
  const token = await deps.getToken(POST_SCOPES)
  if (!token) return 'no-token'
  const lang = userLanguage ?? session.userLanguage
  const sysLocale = session.systemLocale
  const signal = AbortSignal.timeout(CHAIN_TIMEOUT_MS)
  try {
    const logo = await (deps.readLogo ? deps.readLogo() : readTeamsNoticeLogo())
    const card = await postChatMessage(
      deps,
      token,
      session.threadId,
      signal,
      teamsStoppedCardMessage(logo.toString('base64'), lang, sysLocale)
    )
    if (card.ok) {
      auditLog('teams.notice.posted', { variant: 'card', stopped: true })
      return 'posted'
    }
    if (!teamsNoticeTextFallback(card.status)) return 'failed'
    const text = await postChatMessage(deps, token, session.threadId, signal, teamsStoppedTextMessage(lang, sysLocale))
    if (!text.ok) return 'failed'
    auditLog('teams.notice.posted', { variant: 'text', stopped: true })
    return 'posted'
  } catch {
    return 'failed'
  }
}

/** Test seam: forget the in-memory told set. The on-disk record stays. */
export function resetTeamsNoticeMemory(): void {
  toldAt.clear()
  telling.clear()
  stopTeamsObjectionWatch()
  activeConsentSession = null
}

function threadHash(threadId: string): string {
  return createHash('sha256').update(threadId).digest('hex')
}

function toldDirectory(deps: TeamsNoticeDeps): string {
  if (deps.toldDir) return deps.toldDir
  // require, not import(): bytecode-safe. Callers that pass toldDir never read userData.
  const { app } = require('electron') as typeof import('electron')
  return app.getPath('userData')
}

function remember(id: string, at: number): void {
  toldAt.delete(id)
  toldAt.set(id, at)
  while (toldAt.size > TOLD_CAP) {
    const oldest = toldAt.keys().next().value
    if (oldest === undefined) break
    toldAt.delete(oldest)
  }
}

function memoryFresh(id: string, now: number): boolean {
  const at = toldAt.get(id)
  if (at === undefined) return false
  if (at > now || now - at > TOLD_TTL_MS) {
    toldAt.delete(id)
    return false
  }
  return true
}

function compareTold(a: ToldRow, b: ToldRow): number {
  return a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

function parseTold(text: string, now: number): { rows: ToldRow[]; dirty: boolean } {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { rows: [], dirty: true }
  }
  if (!Array.isArray(parsed)) return { rows: [], dirty: true }
  const byId = new Map<string, number>()
  let dirty = false
  for (const item of parsed) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      dirty = true
      continue
    }
    const rec = item as Record<string, unknown>
    const id = rec.id
    const at = rec.at
    if (Object.keys(rec).some((key) => key !== 'id' && key !== 'at')) dirty = true
    if (typeof id !== 'string' || !TOLD_HASH.test(id) || typeof at !== 'number' || !Number.isFinite(at)) {
      dirty = true
      continue
    }
    if (at > now || now - at > TOLD_TTL_MS) {
      dirty = true
      continue
    }
    const prev = byId.get(id)
    if (prev !== undefined) dirty = true
    if (prev === undefined || at > prev) byId.set(id, at)
  }
  let rows = [...byId.entries()].map(([id, at]) => ({ id, at }))
  rows.sort(compareTold)
  if (rows.length > TOLD_CAP) {
    rows = rows.slice(rows.length - TOLD_CAP)
    dirty = true
  }
  if (rows.length !== parsed.length) dirty = true
  return { rows, dirty }
}

async function loadTold(dir: string, now: number): Promise<{ rows: ToldRow[]; dirty: boolean; blocked: boolean }> {
  const path = join(dir, TOLD_FILE)
  try {
    const info = await stat(path)
    if (!info.isFile()) return { rows: [], dirty: false, blocked: true }
    if (info.size > TOLD_MAX_BYTES) return { rows: [], dirty: true, blocked: false }
    const parsed = parseTold(await readFile(path, 'utf8'), now)
    return { ...parsed, blocked: false }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return { rows: [], dirty: false, blocked: false }
    if (code === 'EISDIR' || code === 'ENOTDIR') return { rows: [], dirty: false, blocked: true }
    throw error
  }
}

function mergeTold(rows: readonly ToldRow[], id: string, at: number): ToldRow[] {
  const next = rows.filter((row) => row.id !== id)
  next.push({ id, at })
  next.sort(compareTold)
  return next.length > TOLD_CAP ? next.slice(next.length - TOLD_CAP) : next
}

async function persistTold(dir: string, rows: readonly ToldRow[], log: (message: string) => void): Promise<void> {
  try {
    await writeJsonAtomic(join(dir, TOLD_FILE), rows)
  } catch {
    log('[teams-notice] told-store-write-failed')
  }
}

async function threadFromJoin(
  deps: TeamsNoticeDeps,
  joinUrl: string,
  signal: AbortSignal
): Promise<'no-chat' | { threadId: string; joinWebUrl: string }> {
  const fromLink = threadIdFromJoinUrl(joinUrl)
  if (fromLink) return { threadId: fromLink, joinWebUrl: joinUrl }
  // Newer short links (teams.microsoft.com/meet/…) do not carry the thread id: ask Graph for the meeting's chat.
  const token = await deps.getToken(ONLINE_MEETING_SCOPES)
  if (!token) return 'no-chat'
  const filter = `JoinWebUrl eq '${joinUrl.replace(/'/g, "''")}'`
  const meetingRes = await deps.fetch(`${GRAPH}/me/onlineMeetings?$filter=${encodeURIComponent(filter)}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal
  })
  if (!meetingRes.ok) return 'no-chat'
  const meetings = (await meetingRes.json()) as { value?: Array<{ chatInfo?: { threadId?: string } }> }
  const threadId = meetings.value?.[0]?.chatInfo?.threadId
  return typeof threadId === 'string' && threadId ? { threadId, joinWebUrl: joinUrl } : 'no-chat'
}

type Thread = { threadId: string; joinWebUrl: string }
type Found = 'no-teams-meeting' | 'no-chat' | Thread | { offers: TeamsMeeting[] }

async function chatOf(deps: TeamsNoticeDeps, meeting: TeamsMeeting, signal: AbortSignal): Promise<'no-chat' | Thread> {
  try {
    const found = await threadFromJoin(deps, meeting.joinUrl, signal)
    if (found === 'no-chat') deps.log('[teams-notice] chat:unresolved')
    return found
  } catch (error) {
    deps.log(`[teams-notice] chat:error ${error instanceof Error ? error.name : 'unknown'}`)
    return 'no-chat'
  }
}

/** Of the meetings on the calendar now, the one the running call is shown to be. */
async function chooseFrom(
  deps: TeamsNoticeDeps,
  rows: readonly CalendarEventLite[],
  signal: AbortSignal
): Promise<Found> {
  const meetings = currentTeamsMeetings(rows, deps.now())
  if (meetings.length === 0) return 'no-teams-meeting'
  const titles = await deps.callTitles?.().catch(() => null)
  const shown = meetingShownByCall(titles ?? [], meetings)
  return shown ? chatOf(deps, shown, signal) : { offers: meetings.slice(0, 3) }
}

async function findFromCalendar(deps: TeamsNoticeDeps, token: string, signal: AbortSignal): Promise<Found> {
  const now = deps.now()
  // Wide enough for a long meeting that began hours ago, small enough to stay inside one page of results.
  const start = new Date(now - 8 * 60 * 60_000).toISOString()
  const end = new Date(now + EARLY_START_MS).toISOString()
  const url =
    `${GRAPH}/me/calendarView?startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}` +
    // Same fields as the Agenda's query (calendar.ts EVENT_SELECT), which does get onlineMeeting back: the short
    // select `start,end,isCancelled,onlineMeeting` came back without a join link, so no meeting was ever found.
    '&$select=subject,start,end,location,isAllDay,onlineMeeting,attendees,sensitivity,isCancelled,responseStatus' +
    '&$orderby=start/dateTime&$top=50'
  let rows: CalendarEventLite[]
  try {
    const res = await deps.fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="UTC"' },
      signal
    })
    if (!res.ok) {
      deps.log(`[teams-notice] calendar:http_${res.status}`)
      return 'no-teams-meeting'
    }
    const data = (await res.json()) as { value?: CalendarEventLite[] }
    rows = data.value || []
    if (currentTeamsJoinUrls(rows, now).length !== 1)
      deps.log(`[teams-notice] calendar:no_current ${calendarRowsSummary(rows, now)} ${calendarRowsShape(rows)}`)
    return await chooseFrom(deps, rows, signal)
  } catch (error) {
    deps.log(`[teams-notice] calendar:error ${error instanceof Error ? error.name : 'unknown'}`)
    return 'no-teams-meeting'
  }
}

function knownRows(deps: TeamsNoticeDeps): readonly CalendarEventLite[] | null | undefined {
  if (!deps.knownEvents) return undefined
  let rows: unknown
  try {
    rows = deps.knownEvents()
  } catch {
    return null
  }
  return Array.isArray(rows) ? rows : null
}

/** The current meeting the call is shown to be, or why there is none. A null calendar token is no meeting. */
async function resolveMeeting(deps: TeamsNoticeDeps, signal: AbortSignal): Promise<Found> {
  const known = knownRows(deps)
  if (known !== undefined) return known ? chooseFrom(deps, known, signal) : 'no-teams-meeting'
  const token = await deps.getToken(CALENDAR_SCOPES)
  if (!token) {
    deps.log('[teams-notice] calendar:no_token')
    return 'no-teams-meeting'
  }
  return findFromCalendar(deps, token, signal)
}

async function postChatMessage(
  deps: TeamsNoticeDeps,
  token: string,
  threadId: string,
  signal: AbortSignal,
  payload: unknown
): Promise<Response> {
  return deps.fetch(`${GRAPH}/chats/${encodeURIComponent(threadId)}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal
  })
}

async function rememberPosted(
  dir: string,
  rows: readonly ToldRow[],
  hash: string,
  now: number,
  log: (message: string) => void,
  variant: 'card' | 'text'
): Promise<'posted'> {
  remember(hash, now)
  await persistTold(dir, mergeTold(rows, hash, now), log)
  auditLog('teams.notice.posted', { variant }) // fixed line only: no meeting, chat or user content
  return 'posted'
}

/**
 * Posts the notice in the chat of the Teams meeting happening now, if the setting is on. Never throws; returns
 * what happened. Whenever this recording is running and nothing was posted, the person is told so.
 */
export async function tellTeamsMeetingChat(
  enabled: boolean,
  deps: TeamsNoticeDeps = defaultDeps
): Promise<TeamsNoticeOutcome> {
  clearObjectionPoll()
  activeConsentSession = offered = null // the last recording's chat and button are not this call's
  const mine = run
  if (enabled === true && deps === defaultDeps) {
    let presenceThread = null as string | null
    const presence = await tryTeamsPresenceJoin(true, async () => {
      const signal = AbortSignal.timeout(CHAIN_TIMEOUT_MS)
      const found = await resolveMeeting(deps, signal).catch(() => 'no-teams-meeting' as const)
      if (typeof found === 'string' || !('threadId' in found)) return null
      presenceThread = found.threadId
      return { threadId: found.threadId, joinWebUrl: found.joinWebUrl }
    })
    if (presence.status === 'joined' || presence.status === 'already-joined') {
      // The presence service announced Métis in the chat: objections there must still stop Listen.
      if (presenceThread && mine === run) {
        const { userLanguage, systemLocale } = consentLocale(deps)
        startTeamsObjectionWatch(
          { threadId: presenceThread, postedAtMs: deps.now(), userLanguage, systemLocale, objectionTriggered: false },
          deps
        )
      }
      return 'posted'
    }
    // 'pending-leave-blocked' goes on: the join was skipped, so the room has not been told yet.
    if (presence.status === 'cancelled') return 'posted'
  }
  return report(await tell(enabled, deps, mine), deps, mine)
}

/** One line for the person. A notice that did not go out stays on screen until they dismiss it. */
function report(outcome: TeamsNoticeOutcome, deps: TeamsNoticeDeps, mine: number): TeamsNoticeOutcome {
  if (outcome === 'off') return outcome
  deps.log(`[teams-notice] ${outcome}`)
  // Stop arrived first: there is no running call left to speak about.
  if (outcome === 'stopped' || (outcome !== 'posted' && mine !== run)) return outcome
  // A message posted as the user must not look the same whether the room was told or not: say which.
  const offers = offered?.meetings.map((m) => m.subject.replace(/\s+/g, ' ').trim().slice(0, 80) || 'Teams meeting')
  const extra: TeamsNoticeExtra | undefined =
    outcome === 'posted' || outcome === 'already-told' ? undefined : { sticky: true, ...(offers ? { offers } : {}) }
  try {
    deps.notify?.(TEAMS_NOTICE_LINES[outcome], extra)
    if (extra) takeBack = deps.withdraw ?? null
  } catch {
    // A display failure never changes the outcome.
  }
  return outcome
}

/** The person pressed the button on the line: they say this call is that meeting. Only for the recording it was offered in. */
export async function postOfferedTeamsNotice(
  index: number,
  deps: TeamsNoticeDeps = defaultDeps
): Promise<TeamsNoticeOutcome> {
  const meeting = offered && offered.run === run ? offered.meetings[index] : undefined
  if (!meeting) {
    deps.notify?.(TEAMS_NOTICE_LINES.stopped)
    return 'stopped'
  }
  offered = null
  const mine = run
  return report(await tell(true, deps, mine, meeting), deps, mine)
}

/** The user's language and OS locale for the bilingual consent copy. Test deps pass their own. */
function consentLocale(deps: TeamsNoticeDeps): { userLanguage: string | null; systemLocale: string | null } {
  let userLanguage: string | null = deps.userLanguage ?? null
  let systemLocale: string | null = deps.systemLocale ?? null
  if (deps !== defaultDeps) return { userLanguage, systemLocale }
  try {
    const { getSettings } = require('./store') as typeof import('./store')
    const s = getSettings()
    userLanguage = (s.outputLanguage && s.outputLanguage !== 'auto' ? s.outputLanguage : s.asrLanguage) || null
  } catch {
    userLanguage = null
  }
  try {
    const { app } = require('electron') as typeof import('electron')
    systemLocale = app.getLocale()
  } catch {
    systemLocale = null
  }
  return { userLanguage, systemLocale }
}

async function tell(
  enabled: boolean,
  deps: TeamsNoticeDeps,
  mine: number,
  chosen?: TeamsMeeting
): Promise<TeamsNoticeOutcome> {
  if (enabled !== true) return 'off' // anything other than true posts nothing
  const signal = AbortSignal.timeout(CHAIN_TIMEOUT_MS)
  let found: Found
  try {
    found = chosen ? await chatOf(deps, chosen, signal) : await resolveMeeting(deps, signal)
  } catch {
    return 'no-teams-meeting'
  }
  if (mine !== run) return 'stopped'
  if (typeof found === 'string') return found
  if ('offers' in found) {
    offered = { run: mine, meetings: found.offers }
    return found.offers.length > 1 ? 'two-meetings' : 'unproven'
  }
  const threadId = found.threadId
  const now = deps.now()
  const hash = threadHash(threadId)
  const useBilingualConsent = deps === defaultDeps || deps.bilingualConsent === true
  // The chat was asked earlier (an earlier Listen, or before a restart): keep reading it for objections.
  const watchTold = (askedAt: number): 'already-told' => {
    if (useBilingualConsent && mine === run) {
      const { userLanguage, systemLocale } = consentLocale(deps)
      startTeamsObjectionWatch(
        { threadId, postedAtMs: askedAt, userLanguage, systemLocale, objectionTriggered: false },
        deps
      )
    }
    return 'already-told'
  }
  if (telling.has(hash)) return 'already-told'
  if (memoryFresh(hash, now)) return watchTold(toldAt.get(hash) ?? now)
  let owned = ''
  let dir = ''
  let loaded: Awaited<ReturnType<typeof loadTold>> | null = null
  try {
    dir = toldDirectory(deps)
    loaded = await loadTold(dir, now)
  } catch {
    loaded = null
  }
  if (loaded) {
    if (telling.has(hash)) return 'already-told'
    if (loaded.blocked) return 'failed'
    const known = loaded.rows.find((row) => row.id === hash)
    if (known) {
      if (loaded.dirty) await persistTold(dir, loaded.rows, deps.log)
      remember(hash, known.at)
      return watchTold(known.at)
    }
  }
  const token = await deps.getToken(POST_SCOPES)
  if (!token) return 'no-token'
  if (!loaded) return 'failed'
  const store = loaded
  try {
    if (telling.has(hash)) return 'already-told'
    owned = hash
    telling.add(hash)
    const logo = await (deps.readLogo ? deps.readLogo() : readTeamsNoticeLogo())
    const { userLanguage, systemLocale } = consentLocale(deps)
    const cardPayload = useBilingualConsent
      ? teamsConsentCardMessage(logo.toString('base64'), userLanguage, systemLocale)
      : teamsNoticeCardMessage(logo.toString('base64'))
    // "Métis is recording this call" must not reach the chat after Stop.
    if (mine !== run) return 'stopped'
    const card = await postChatMessage(deps, token, threadId, signal, cardPayload)
    if (card.ok) {
      if (useBilingualConsent && mine === run) {
        startTeamsObjectionWatch(
          { threadId, postedAtMs: now, userLanguage, systemLocale, objectionTriggered: false },
          deps
        )
      }
      return rememberPosted(dir, store.rows, hash, now, deps.log, 'card')
    }
    if (!teamsNoticeTextFallback(card.status)) return 'failed'
    const textPayload = useBilingualConsent
      ? teamsConsentTextMessage(userLanguage, systemLocale)
      : teamsNoticeTextMessage()
    const text = await postChatMessage(deps, token, threadId, signal, textPayload)
    if (!text.ok) return 'failed'
    if (useBilingualConsent && mine === run) {
      startTeamsObjectionWatch(
        { threadId, postedAtMs: now, userLanguage, systemLocale, objectionTriggered: false },
        deps
      )
    }
    return rememberPosted(dir, store.rows, hash, now, deps.log, 'text')
  } catch {
    return 'failed'
  } finally {
    if (owned) telling.delete(owned)
  }
}
