import type { IpcRenderer } from 'electron'
import {
  MEETING_COUNTDOWN_IPC,
  MeetingCountdownNoticeSchema,
  type MeetingCountdownNotice
} from '../shared/meeting-countdown'

type Unsub = () => void

/** The auto record countdown bridge: hear it start and end, confirm it is on screen, cancel it. */
export function createMeetingCountdownPreloadApi(ipc: Pick<IpcRenderer, 'on' | 'removeListener' | 'invoke'>): {
  onMeetingCountdown(cb: (notice: MeetingCountdownNotice) => void): Unsub
  onMeetingCountdownEnd(cb: (id: string) => void): Unsub
  meetingCountdownAck(id: string): Promise<void>
  meetingCountdownCancel(id: string): Promise<void>
  /** QA identity builds only: main has no handler for it anywhere else. */
  meetingCountdownQaTrigger(): Promise<void>
} {
  return {
    onMeetingCountdown: (cb) => {
      const handler = (_e: unknown, raw: unknown): void => {
        const parsed = MeetingCountdownNoticeSchema.safeParse(raw)
        if (parsed.success) cb(parsed.data)
      }
      ipc.on(MEETING_COUNTDOWN_IPC.show, handler)
      return () => ipc.removeListener(MEETING_COUNTDOWN_IPC.show, handler)
    },
    onMeetingCountdownEnd: (cb) => {
      const handler = (_e: unknown, id: unknown): void => {
        if (typeof id === 'string') cb(id)
      }
      ipc.on(MEETING_COUNTDOWN_IPC.end, handler)
      return () => ipc.removeListener(MEETING_COUNTDOWN_IPC.end, handler)
    },
    meetingCountdownAck: (id) => ipc.invoke(MEETING_COUNTDOWN_IPC.ack, { id }),
    meetingCountdownCancel: (id) => ipc.invoke(MEETING_COUNTDOWN_IPC.cancel, { id }),
    meetingCountdownQaTrigger: () => ipc.invoke(MEETING_COUNTDOWN_IPC.qaTrigger)
  }
}
