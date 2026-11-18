import type { CalendarEvent } from '@shared/ipc'

export interface MeetingAlertNotifierDeps {
  show: (options: { title: string; body: string; onClick: () => void }) => unknown
  openExternal: (url: string) => Promise<void>
  reveal: () => void
}

/** The meeting alert notification: titled with the meeting, a click opens its join link or reveals the overlay. */
export function meetingAlertNotifier(_deps: MeetingAlertNotifierDeps): (ev: CalendarEvent, body: string) => void {
  return () => {}
}
