import type { CalendarEvent } from '@shared/ipc'
import { openExternalLink } from '../features/links/open-external-link'

export interface MeetingAlertNotifierDeps {
  show: (options: { title: string; body: string; onClick: () => void }) => unknown
  openExternal: (url: string) => Promise<void>
  reveal: () => void
}

/**
 * The meeting alert notification: titled with the meeting. A click opens its join link (https only) and nothing
 * else; with no link, or one that does not open, it reveals the overlay. It never starts a recording.
 */
export function meetingAlertNotifier(deps: MeetingAlertNotifierDeps): (ev: CalendarEvent, body: string) => void {
  return (ev, body) => {
    const onClick = (): void => {
      if (!ev.joinUrl || !/^https:/i.test(ev.joinUrl)) {
        deps.reveal()
        return
      }
      void openExternalLink(ev.joinUrl, { openExternal: deps.openExternal, notifyFailure: deps.reveal })
    }
    try {
      deps.show({ title: ev.subject, body, onClick })
    } catch {
      /* notifications may be blocked by the OS */
    }
  }
}
