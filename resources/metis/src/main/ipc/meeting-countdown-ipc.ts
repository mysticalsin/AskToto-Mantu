import type { IpcMain, IpcMainInvokeEvent } from 'electron'

export interface MeetingCountdownIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow(event: IpcMainInvokeEvent): void
  /** The overlay rendered the countdown with this id. */
  ack(id: string): void
  /** The owner pressed Cancel on the countdown with this id. */
  cancel(id: string): void
}

/** The overlay's answers to the auto record countdown. Main window only; unknown ids are the caller's to ignore. */
export function registerMeetingCountdownIpc(_deps: MeetingCountdownIpcDeps): void {}
