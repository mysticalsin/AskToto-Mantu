import { getGraphToken } from './auth'
import { BoundedSet } from './bounded-set'
import { auditLog, mainLog } from './logger'
import { COMMAND_CONFIRM_IPC } from '@shared/metis-command-contract'
import { TEAMS_NOTICE_LINES, TEAMS_NOTICE_TEXT } from '@shared/teams-chat-notice'

export { TEAMS_NOTICE_TEXT }

/**
 * Teams chat notice. OFF unless the user turns it on in Settings > Calendar (a message posted as the user is
 * never sent without that opt-in). When it is on and Listen starts during a Teams meeting on the signed-in user's
 * calendar, Métis posts one line (TEAMS_NOTICE_TEXT, shown in full next to the setting) in that meeting's chat, as
 * the user, so everyone in the call knows notes are being taken. Once per meeting chat per app run; a second Listen
 * in the same meeting posts nothing.
 *
 * Tenant prerequisite: the Entra app registration needs the delegated Graph permission `ChatMessage.Send` (and
 * `OnlineMeetings.Read`, already there for the Teams transcript) with admin consent. Until then the silent token
 * request returns null and this stays quiet. Every failure path returns an outcome and logs; nothing here may
 * break or delay Listen.
 */

const GRAPH = 'https://graph.microsoft.com/v1.0'
export const TEAMS_NOTICE_SCOPES = ['Calendars.Read', 'OnlineMeetings.Read', 'ChatMessage.Send']
// A Listen up to 10 minutes before the invite's start still belongs to that meeting.
const EARLY_START_MS = 10 * 60_000
// The house bound for one outbound Graph exchange (see graph-transcript.ts's CHAIN_TIMEOUT_MS).
const CHAIN_TIMEOUT_MS = 15_000

export type TeamsNoticeOutcome =
  | 'posted'
  | 'off'
  | 'already-told'
  | 'no-token'
  | 'no-teams-meeting'
  | 'no-chat'
  | 'failed'

export interface TeamsNoticeDeps {
  now: () => number
  getToken: (scopes: string[]) => Promise<string | null>
  fetch: typeof fetch
  log: (message: string) => void
  /** Shows the person the outcome as one line (the overlay's own notice line). */
  notify?: (line: string) => void
}

interface CalendarEventLite {
  isCancelled?: boolean
  start?: { dateTime?: string }
  end?: { dateTime?: string }
  onlineMeeting?: { joinUrl?: string } | null
}

/** Graph returns calendar times as naive UTC under `Prefer: outlook.timezone="UTC"`. */
function utcMs(dateTime: string | undefined): number {
  if (!dateTime) return Number.NaN
  return Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(dateTime) ? dateTime : `${dateTime}Z`)
}

/**
 * The Teams meeting happening now: started (or starts within 10 minutes) and not over. Listen carries no meeting
 * link, so when two different Teams meetings overlap, nothing is posted rather than guessing the wrong chat.
 */
export function currentTeamsJoinUrl(events: readonly CalendarEventLite[], now: number): string | null {
  const urls = new Set<string>()
  for (const ev of events) {
    const joinUrl = ev?.onlineMeeting?.joinUrl
    if (ev?.isCancelled || typeof joinUrl !== 'string' || !joinUrl) continue
    const start = utcMs(ev.start?.dateTime)
    const end = utcMs(ev.end?.dateTime)
    if (start - EARLY_START_MS <= now && now < end) urls.add(joinUrl)
  }
  return urls.size === 1 ? [...urls][0] : null
}

/** A classic Teams join link carries the meeting chat's thread id (`19:meeting_…@thread.v2`) in its path. */
export function threadIdFromJoinUrl(joinUrl: string): string | null {
  const match = /\/l\/meetup-join\/([^/?#]+)/.exec(joinUrl)
  if (!match) return null
  let id: string
  try {
    id = decodeURIComponent(match[1])
  } catch {
    return null
  }
  return /^19:[^/\s]+@thread\.(?:v2|tacv2|skype)$/.test(id) ? id : null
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
  notify: (line) => {
    // The page's notice line is the one the voice-action card already uses; any window showing it takes the line.
    void import('electron').then(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send(COMMAND_CONFIRM_IPC.notice, { code: 'teams_notice', copy: line })
      }
    }, () => undefined)
  }
}

// Meeting chats already told in this app run, and the ones being told right now (two quick Listens).
const told = new BoundedSet<string>(500)
const telling = new Set<string>()

/** Test seam: forget which chats were told. */
export function resetTeamsNoticeMemory(): void {
  told.clear()
  telling.clear()
}

async function findThreadId(
  deps: TeamsNoticeDeps,
  token: string,
  signal: AbortSignal
): Promise<'no-teams-meeting' | 'no-chat' | { threadId: string }> {
  const now = deps.now()
  // Wide enough for a long meeting that began hours ago, small enough to stay inside one page of results.
  const start = new Date(now - 8 * 60 * 60_000).toISOString()
  const end = new Date(now + EARLY_START_MS).toISOString()
  const url =
    `${GRAPH}/me/calendarView?startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}` +
    '&$select=start,end,isCancelled,onlineMeeting&$top=50'
  const res = await deps.fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="UTC"' },
    signal
  })
  if (!res.ok) return 'no-teams-meeting'
  const data = (await res.json()) as { value?: CalendarEventLite[] }
  const joinUrl = currentTeamsJoinUrl(data.value || [], now)
  if (!joinUrl) return 'no-teams-meeting'
  const fromLink = threadIdFromJoinUrl(joinUrl)
  if (fromLink) return { threadId: fromLink }
  // Newer short links (teams.microsoft.com/meet/…) do not carry the thread id: ask Graph for the meeting's chat.
  const filter = `JoinWebUrl eq '${joinUrl.replace(/'/g, "''")}'`
  const meetingRes = await deps.fetch(`${GRAPH}/me/onlineMeetings?$filter=${encodeURIComponent(filter)}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal
  })
  if (!meetingRes.ok) return 'no-chat'
  const meetings = (await meetingRes.json()) as { value?: Array<{ chatInfo?: { threadId?: string } }> }
  const threadId = meetings.value?.[0]?.chatInfo?.threadId
  return typeof threadId === 'string' && threadId ? { threadId } : 'no-chat'
}

/**
 * Posts the notice in the chat of the Teams meeting happening now, if the setting is on. Never throws; returns
 * what happened so the caller (and the log) can tell a quiet skip from a post.
 */
export async function tellTeamsMeetingChat(
  enabled: boolean,
  deps: TeamsNoticeDeps = defaultDeps
): Promise<TeamsNoticeOutcome> {
  const outcome = await tell(enabled, deps)
  if (outcome !== 'off') {
    deps.log(`[teams-notice] ${outcome}`)
    // A message posted as the user must not look the same whether the room was told or not: say which.
    try {
      deps.notify?.(TEAMS_NOTICE_LINES[outcome])
    } catch {
      // A display failure never changes the outcome.
    }
  }
  return outcome
}

async function tell(enabled: boolean, deps: TeamsNoticeDeps): Promise<TeamsNoticeOutcome> {
  if (enabled !== true) return 'off' // strictly opt-in: anything but an explicit true posts nothing
  const token = await deps.getToken(TEAMS_NOTICE_SCOPES)
  if (!token) return 'no-token'
  const signal = AbortSignal.timeout(CHAIN_TIMEOUT_MS)
  let threadId = ''
  try {
    const found = await findThreadId(deps, token, signal)
    if (typeof found === 'string') return found
    if (told.has(found.threadId) || telling.has(found.threadId)) return 'already-told'
    threadId = found.threadId
    telling.add(threadId)
    const res = await deps.fetch(`${GRAPH}/chats/${encodeURIComponent(threadId)}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: { contentType: 'text', content: TEAMS_NOTICE_TEXT } }),
      signal
    })
    if (!res.ok) return 'failed'
    told.add(threadId)
    auditLog('teams.notice.posted', {}) // the fixed line only: no meeting, chat or user content
    return 'posted'
  } catch {
    return 'failed'
  } finally {
    if (threadId) telling.delete(threadId)
  }
}
