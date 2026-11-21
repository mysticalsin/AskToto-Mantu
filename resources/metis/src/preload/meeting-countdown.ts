import type { IpcRenderer } from 'electron'
import {
  MEETING_COUNTDOWN_IPC,
  MeetingCountdownNoticeSchema,
  type MeetingCountdownNotice
} from '../shared/meeting-countdown'

declare const __METIS_QA_IDENTITY__: boolean

type Unsub = () => void

/** The auto record countdown bridge: hear it start and end, confirm it is on screen, cancel it. */
export function createMeetingCountdownPreloadApi(ipc: Pick<IpcRenderer, 'on' | 'removeListener' | 'invoke'>): {
  onMeetingCountdown(cb: (notice: MeetingCountdownNotice) => void): Unsub
  onMeetingCountdownEnd(cb: (id: string) => void): Unsub
  meetingCountdownAck(id: string): Promise<void>
  meetingCountdownCancel(id: string): Promise<void>
  meetingCountdownHidden(id: string): Promise<void>
} & Partial<MeetingCountdownQaApi> {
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
    meetingCountdownHidden: (id) => ipc.invoke(MEETING_COUNTDOWN_IPC.hidden, { id }),
    // A compile-time literal: a shipping preload drops the bridge and its channel name with this branch.
    ...(__METIS_QA_IDENTITY__ ? createMeetingCountdownQaApi(ipc) : {})
  }
}

export interface MeetingCountdownQaApi {
  /** QA identity builds only: main has no handler for it anywhere else. */
  meetingCountdownQaTrigger(): Promise<void>
}

/** The QA trigger bridge. Its channel is a literal and the packaged-bytes marker of the preload bundle. */
export function createMeetingCountdownQaApi(ipc: Pick<IpcRenderer, 'invoke'>): MeetingCountdownQaApi {
  return { meetingCountdownQaTrigger: () => ipc.invoke('meetingCountdown:qaTrigger') }
}
