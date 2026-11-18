/**
 * overlay-air-ipc.ts — the renderer's report that the pointer is over the overlay's transparent air
 * (see windows/overlay-pointer.ts). Sender-checked; anything but a literal `true` reads as "over the widget",
 * so a malformed report can only make the window take the mouse, never pass it through.
 */
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { IPC } from '@shared/ipc'

export interface OverlayAirIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  /** Store the report and re-apply the window's mouse-ignore state. */
  setPointerOverAir: (air: boolean) => void
}

export function registerOverlayAirIpc(deps: OverlayAirIpcDependencies): void {
  deps.ipcMain.handle(IPC.windowAirClickThrough, (event, air: unknown) => {
    deps.assertMainWindow(event)
    deps.setPointerOverAir(air === true)
  })
}
