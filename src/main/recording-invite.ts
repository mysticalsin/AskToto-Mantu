/**
 * What each recording was booked as: the calendar title and invitees chosen when listening started, keyed by the
 * recording's start time. It sits outside features so the calendar read that chooses and the save that writes it can
 * both reach it. Nothing else inherits it: an import or a pulled transcript has no entry.
 */
import type { CalendarEventWithAttendees } from './calendar'
import { judgeCallWindows } from './call-window-match'
import { recordingMeetingStart } from './features/live-coach/recording-session'

export { noteRecording, onRecordingEnded, recordingMeetingStart } from './features/live-coach/recording-session'

export interface RecordingInvite {
  operatorName: string | null
  attendees: string[]
  subject: string | null
  /** The calendar event, and the name it has in the calendar memory. Without `data` once the event is private. */
  event?: { id: string; data?: CalendarEventWithAttendees }
}

const INVITE_CAP = 50
const WINDOW_TITLE_CAP = 100
const CALL_APP = /teams|zoom|meet|webex/i
const invites = new Map<number, RecordingInvite>()
const windows = new Map<number, Set<string>>()
let epoch = 0

/** Moves each time everything is forgotten, so a calendar answer asked for before then is not kept. */
export function recordingInviteEpoch(): number {
  return epoch
}

/** Sign-out, account change and "Delete all": nobody's names stay in memory. */
export function clearRecordingInvites(): void {
  epoch += 1
  invites.clear()
  windows.clear()
}

/** The call windows open now, kept in memory only, as evidence of which meeting the running recording is. */
export function noteCallWindowTitles(titles: readonly string[] | null): void {
  const meeting = recordingMeetingStart()
  if (meeting === null || !titles) return
  const seen = windows.get(meeting) ?? new Set<string>()
  for (const title of titles) {
    if (seen.size < WINDOW_TITLE_CAP && CALL_APP.test(title)) seen.add(title)
  }
  windows.set(meeting, seen)
  while (windows.size > INVITE_CAP) windows.delete(windows.keys().next().value!)
}

/** The first choice wins: a meeting that overruns keeps its own title and invitees. */
export function pinRecordingInvite(startedAt: number, invite: RecordingInvite): void {
  if (invites.has(startedAt)) return
  const subject = (invite.subject ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  invites.set(startedAt, {
    operatorName: invite.operatorName,
    attendees: [...invite.attendees],
    subject: subject && !/^\(no subject\)$/i.test(subject) ? subject.slice(0, 120) : null,
    ...(invite.event ? { event: invite.event } : {})
  })
  while (invites.size > INVITE_CAP) invites.delete(invites.keys().next().value!)
}

/** The calendar event of that name as the last recording that was booked as it saw it. Known until the app is closed. */
export function bookedEvent(id: string): CalendarEventWithAttendees | undefined {
  let last: CalendarEventWithAttendees | undefined
  for (const { event } of invites.values()) if (event?.id === id) last = event.data
  return last
}

/** The event of that name is private now, so what its recordings saw of it is not used any more. */
export function hideBookedEvent(id: string): void {
  for (const invite of invites.values()) if (invite.event?.id === id) invite.event = { id }
}

/** Whether that recording was booked at all, even on an invite its call window later ruled out. */
export function hasRecordingInvite(startedAt: number): boolean {
  return invites.has(startedAt)
}

/**
 * The invite as a hint about that recording: none when its call window was another meeting, and `callMatched` only
 * when a window showed this one.
 */
export function recordingInvite(startedAt: number): (RecordingInvite & { callMatched: boolean }) | null {
  const invite = invites.get(startedAt)
  if (!invite) return null
  const verdict = judgeCallWindows(windows.get(startedAt) ?? [], invite.subject, invite.attendees)
  return verdict === 'other' ? null : { ...invite, callMatched: verdict === 'matched' }
}
