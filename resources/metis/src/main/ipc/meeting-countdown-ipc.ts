import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { MEETING_COUNTDOWN_IPC, MeetingCountdownIdSchema } from '@shared/meeting-countdown'

export interface MeetingCountdownIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow(event: IpcMainInvokeEvent): void
  /** The overlay rendered the countdown with this id. */
  ack(id: string): void
  /** The owner pressed Cancel on the countdown with this id. */
  cancel(id: string): void
}

/** The overlay's answers to the auto record countdown. Main window only; unknown ids are the caller's to ignore. */
export function registerMeetingCountdownIpc(deps: MeetingCountdownIpcDeps): void {
  const answer = (channel: string, run: (id: string) => void): void => {
    deps.ipcMain.handle(channel, (event, raw: unknown) => {
      deps.assertMainWindow(event)
      const parsed = MeetingCountdownIdSchema.safeParse(raw)
      if (parsed.success) run(parsed.data.id)
    })
  }
  answer(MEETING_COUNTDOWN_IPC.ack, deps.ack)
  answer(MEETING_COUNTDOWN_IPC.cancel, deps.cancel)
}
