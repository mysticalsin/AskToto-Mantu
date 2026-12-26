import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { DISPLAY_TARGET_IPC, type DisplayChoices } from '@shared/display-target'

/** The Settings picker's read of the connected displays. Only the main window may ask; it carries no desktop content. */
export function registerDisplayTargetIpc(deps: {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow(event: IpcMainInvokeEvent): void
  target: { choices(): DisplayChoices }
}): void {
  deps.ipcMain.handle(DISPLAY_TARGET_IPC.list, (event: IpcMainInvokeEvent): DisplayChoices => {
    deps.assertMainWindow(event)
    return deps.target.choices()
  })
}
