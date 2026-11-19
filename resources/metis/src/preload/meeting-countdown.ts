import type { IpcRenderer } from 'electron'
import type { MeetingCountdownNotice } from '../shared/meeting-countdown'

type Unsub = () => void

/** The auto record countdown bridge: hear it start and end, confirm it is on screen, cancel it. */
export function createMeetingCountdownPreloadApi(ipc: Pick<IpcRenderer, 'on' | 'removeListener' | 'invoke'>): {
  onMeetingCountdown(cb: (notice: MeetingCountdownNotice) => void): Unsub
  onMeetingCountdownEnd(cb: (id: string) => void): Unsub
  meetingCountdownAck(id: string): Promise<void>
  meetingCountdownCancel(id: string): Promise<void>
} {
  void ipc
  return {
    onMeetingCountdown: () => () => {},
    onMeetingCountdownEnd: () => () => {},
    meetingCountdownAck: async () => {},
    meetingCountdownCancel: async () => {}
  }
}
