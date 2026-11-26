import type { IpcRenderer } from 'electron'
import { AUTH_SIGN_IN_CANCEL_IPC } from '../shared/contracts/auth-sign-in-cancel'

/** The sign-in wall's "Cancel and start over": tells main to drop the browser sign-in it is waiting on. */
export function createSignInCancelPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): { cancelSignIn(): Promise<void> } {
  return { cancelSignIn: () => ipc.invoke(AUTH_SIGN_IN_CANCEL_IPC.cancel) }
}
