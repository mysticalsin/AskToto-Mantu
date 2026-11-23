import { IPC } from '@shared/ipc'
import { signInSkipAction } from '@shared/sso-onboarding'
import { getSettings, setSettings } from '../store'

type SsoIpcEvent = Electron.IpcMainInvokeEvent
type SsoIpcMain = Pick<Electron.IpcMain, 'handle'>

/** Skip for now on the exclusive sign-in wall. Name is required. This does not open a Microsoft session. */
export function registerSsoSkipIpc(
  ipcMain: SsoIpcMain,
  assertMainWindow: (event: SsoIpcEvent) => void
): void {
  ipcMain.handle(IPC.authSkip, (event, name: unknown) => {
    assertMainWindow(event)
    const action = signInSkipAction(typeof name === 'string' ? name : '')
    if (!action.ok) return { ok: false as const, error: action.error }
    const current = getSettings()
    setSettings({
      microsoftAuth: 'skipped',
      profile: { ...current.profile, name: action.name }
    })
    return { ok: true as const }
  })
}
