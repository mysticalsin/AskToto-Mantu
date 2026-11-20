import type { IpcMain } from 'electron'
import { IPC } from '@shared/ipc'

export interface DustLoginCancelIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  /** Throws for any sender that is not the main window's top frame. */
  assertMainWindow(event: never): void
  cancel(): void
}

export function registerDustLoginCancelIpc(deps: DustLoginCancelIpcDeps): void {
  // Supersedes a begin still minting its code (dust-oauth.ts). No credential moves, so no auth gate.
  deps.ipcMain.handle(IPC.dustLoginCancel, (event) => {
    deps.assertMainWindow(event as never)
    deps.cancel()
  })
}
