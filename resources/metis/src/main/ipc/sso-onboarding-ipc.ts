import { IPC } from '@shared/ipc'
import { skippedAuthSettingsPatch } from '@shared/sso-onboarding'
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
    const current = getSettings()
    const built = skippedAuthSettingsPatch(current.profile, typeof name === 'string' ? name : '')
    if (!built.ok) return { ok: false as const, error: built.error }
    setSettings(built.patch)
    return { ok: true as const }
  })
}
