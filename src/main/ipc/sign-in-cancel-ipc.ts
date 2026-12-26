import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { AUTH_SIGN_IN_CANCEL_IPC } from '@shared/contracts/auth-sign-in-cancel'

export interface SignInCancelIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow(event: IpcMainInvokeEvent): void
  cancelSignIn(): void
}

/** The sign-in wall's "Cancel and start over". Main window only; nobody is signed in while the wall is up. */
export function registerSignInCancelIpc(deps: SignInCancelIpcDeps): void {
  deps.ipcMain.handle(AUTH_SIGN_IN_CANCEL_IPC.cancel, (event) => {
    deps.assertMainWindow(event)
    deps.cancelSignIn()
  })
}
