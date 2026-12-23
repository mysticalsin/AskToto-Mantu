/** Which calendar rows may name the chat the recording notice is written in. */
import { EARLY_START_MS } from './teams-meeting-notice-assets'

export interface CalendarEventLite {
  isCancelled?: boolean
  isAllDay?: boolean
  responseStatus?: { response?: string } | null
  start?: { dateTime?: string }
  end?: { dateTime?: string }
  onlineMeeting?: { joinUrl?: string } | null
}

/** Graph returns calendar times as naive UTC under `Prefer: outlook.timezone="UTC"`. */
export function utcMs(dateTime: string | undefined): number {
  if (!dateTime) return Number.NaN
  return Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(dateTime) ? dateTime : `${dateTime}Z`)
}

/**
 * The links of the meetings on now or about to start. A declined or all day event is not a meeting the person is
 * in: an unplanned call recorded meanwhile must not write in its chat.
 */
export function currentTeamsJoinUrls(events: readonly CalendarEventLite[], now: number): string[] {
  const urls = new Set<string>()
  for (const ev of events) {
    const joinUrl = ev?.onlineMeeting?.joinUrl
    if (ev?.isCancelled || typeof joinUrl !== 'string' || !joinUrl) continue
    if (ev.isAllDay || ev.responseStatus?.response === 'declined') continue
    const start = utcMs(ev.start?.dateTime)
    const end = utcMs(ev.end?.dateTime)
    if (start - EARLY_START_MS <= now && now < end) urls.add(joinUrl)
  }
  return [...urls]
}
