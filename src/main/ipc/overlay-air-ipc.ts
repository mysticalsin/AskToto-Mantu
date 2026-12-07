/**
 * The renderer's report that the pointer is over the overlay's transparent air
 * (windows/overlay-pointer.ts). Sender-checked. Only a literal `true` is air, so a malformed
 * report can only make the window take the mouse, never pass it through.
 */
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { IPC } from '@shared/ipc'
import { OVERLAY_ASK_TYPING } from '@shared/overlay-ask-typing'
import { focusBoundOverlayForAsk } from '../windows/overlay-key-window'

export { registerWindowControlsIpc } from './window-controls-ipc'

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
  // No payload: a text field in the overlay needs the key window. Sender-checked.
  deps.ipcMain.handle(OVERLAY_ASK_TYPING, (event) => {
    deps.assertMainWindow(event)
    focusBoundOverlayForAsk()
  })
}
