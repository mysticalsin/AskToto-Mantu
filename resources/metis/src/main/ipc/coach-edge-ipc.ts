/**
 * The Métis Coach is the right-edge dock in the overlay. This channel still accepts a publish.
 * It does not open a second window.
 */
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { COACH_EDGE_IPC } from '@shared/coach-edge'
import type { AuthorizeSender, SenderEventLike } from './sender-auth'

/** Sign-out used to close a coach window. The dock is the overlay, so there is nothing to close. */
export function revokeCoachSurface(): void {}

export function registerCoachEdgeIpc(deps: {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender: AuthorizeSender
  display?: unknown
  sessionGeneration?: () => number
}): void {
  void deps.sessionGeneration
  deps.ipcMain.handle(COACH_EDGE_IPC, (event: IpcMainInvokeEvent, op: unknown) => {
    if (op !== 'state') return
    deps.authorizeSender(event as unknown as SenderEventLike, {
      surface: 'coach-edge.state',
      requireOwner: true,
      allowedFrames: 'main-window-top'
    })
  })
}
