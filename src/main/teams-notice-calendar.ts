/** Which calendar rows may name the chat the recording notice is written in. */
import { noticeSubject } from './calendar/notice-subject'
import { EARLY_START_MS } from './teams-meeting-notice-assets'

export interface CalendarEventLite {
  subject?: string | null
  isCancelled?: boolean
  isAllDay?: boolean
  responseStatus?: { response?: string } | null
  start?: { dateTime?: string }
  end?: { dateTime?: string }
  onlineMeeting?: { joinUrl?: string } | null
  sensitivity?: string
}

/** Graph returns calendar times as naive UTC under `Prefer: outlook.timezone="UTC"`. */
export function utcMs(dateTime: string | undefined): number {
  if (!dateTime) return Number.NaN
  return Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(dateTime) ? dateTime : `${dateTime}Z`)
}

export interface TeamsMeeting {
  joinUrl: string
  subject: string
  /** Start of this occurrence in the calendar, when known. */
  start?: number
  sensitivity?: string
}

/**
 * What the button on the line calls a meeting. The line sits on screen like a notice and follows the same rule for
 * titles; the start then tells such meetings apart.
 */
export function offerName({ subject, start, sensitivity }: TeamsMeeting): string {
  const title = subject.replace(/\s+/g, ' ').trim().slice(0, 80) || 'Teams meeting'
  const shown = noticeSubject({ subject: title, sensitivity })
  if (shown === title || !start) return shown
  return `${shown} (${new Date(start).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })})`
}

/**
 * The meetings on now or about to start, one per link. A declined or all day event is not a meeting the person is
 * in: an unplanned call recorded meanwhile must not write in its chat.
 */
export function currentTeamsMeetings(events: readonly CalendarEventLite[], now: number): TeamsMeeting[] {
  const meetings = new Map<string, TeamsMeeting>()
  for (const ev of events) {
    const joinUrl = ev?.onlineMeeting?.joinUrl
    if (ev?.isCancelled || typeof joinUrl !== 'string' || !joinUrl) continue
    if (ev.isAllDay || ev.responseStatus?.response === 'declined') continue
    const start = utcMs(ev.start?.dateTime)
    const end = utcMs(ev.end?.dateTime)
    if (!(start - EARLY_START_MS <= now && now < end)) continue
    const seen = meetings.get(joinUrl)?.start
    if (seen === undefined || start > seen)
      meetings.set(joinUrl, { joinUrl, subject: ev.subject ?? '', start, sensitivity: ev.sensitivity })
  }
  return [...meetings.values()]
}

/** The links of those meetings. */
export function currentTeamsJoinUrls(events: readonly CalendarEventLite[], now: number): string[] {
  return currentTeamsMeetings(events, now).map((meeting) => meeting.joinUrl)
}

/** Counts only (never a link or subject): why no current meeting was chosen. */
export function calendarRowsSummary(events: readonly CalendarEventLite[], now: number): string {
  let withJoin = 0
  let cancelled = 0
  let nearest: number | null = null
  for (const ev of events) {
    if (ev?.isCancelled) cancelled++
    const joinUrl = ev?.onlineMeeting?.joinUrl
    if (typeof joinUrl !== 'string' || !joinUrl) continue
    withJoin++
    const start = utcMs(ev.start?.dateTime)
    if (Number.isFinite(start) && (nearest === null || Math.abs(start - now) < Math.abs(nearest - now))) nearest = start
  }
  const nearestMin = nearest === null ? 'none' : String(Math.round((nearest - now) / 60_000))
  return `rows=${events.length} cancelled=${cancelled} withJoin=${withJoin} current=${currentTeamsJoinUrls(events, now).length} nearestStartMin=${nearestMin}`
}

/** Field names only (never values) of the rows, and what onlineMeeting looked like: missing, null or no joinUrl. */
export function calendarRowsShape(events: readonly unknown[]): string {
  const keys = new Set<string>()
  let missing = 0
  let nul = 0
  let noJoin = 0
  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue
    for (const k of Object.keys(ev)) if (!k.startsWith('@odata')) keys.add(k)
    if (!('onlineMeeting' in ev)) missing++
    else {
      const om = (ev as { onlineMeeting?: unknown }).onlineMeeting
      if (om === null) nul++
      else if (!om || typeof om !== 'object' || typeof (om as { joinUrl?: unknown }).joinUrl !== 'string') noJoin++
    }
  }
  return `onlineMeeting:missing=${missing},null=${nul},noJoinUrl=${noJoin} keys=${[...keys].sort().join(',')}`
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
