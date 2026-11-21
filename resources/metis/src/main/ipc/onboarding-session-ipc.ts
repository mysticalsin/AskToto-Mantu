import { app, type IpcMain, type IpcMainInvokeEvent } from 'electron'
import type { SignInResult } from '@shared/ipc'
import { authStatus } from '../auth'
import { applySignedInProfile } from '../graph-profile'
import { IPC } from '@shared/ipc'
import { applyTemporarySsoSkip } from '../temporary-sso-skip'
import { getSettings, setSettings } from '../store'

/** Sign-in profile wiring. index.ts registers this in one line. */
export async function handleAuthSignIn(
  event: IpcMainInvokeEvent,
  deps: {
    assertMainWindow(event: IpcMainInvokeEvent): void
    authSignIn(): Promise<SignInResult>
    onSignedIn(): Promise<unknown>
    prewarmCli(): void
    refreshScreenPreprocess(): void
    onVoiceSignedIn(): void
  }
): Promise<SignInResult> {
  deps.assertMainWindow(event)
  const status = await deps.authSignIn()
  if (status.ok && status.configured !== false) {
    try {
      setSettings(
        await applySignedInProfile(getSettings(), authStatus().name, {
          accountEmail: authStatus().email,
          accountDir: app.getPath('userData')
        })
      ) // profile: name and jobTitle
    } catch {
      /* same store guard as sign-out */
    }
  }
  if (status.ok && status.configured) await deps.onSignedIn()
  deps.prewarmCli()
  deps.refreshScreenPreprocess()
  deps.onVoiceSignedIn()
  return status
}

export function registerAuthSkip(
  ipcMain: Pick<IpcMain, 'handle'>,
  assertMainWindow: (event: IpcMainInvokeEvent) => void
): void {
  ipcMain.handle(IPC.authSkip, async (event, name: unknown) => {
    assertMainWindow(event)
    return applyTemporarySsoSkip(name)
  })
}

export function markMicrosoftSignedOut(): void {
  try {
    setSettings({ microsoftAuth: 'signedOut' })
  } catch {
    /* The settings store can be unavailable while the process is already tearing down. */
  }
}
