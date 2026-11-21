import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { LOCAL_PIM_IPC, type LocalPimAccessResult, type LocalPimSnapshot } from '@shared/local-pim'
import { readLocalPim, requestLocalPimAccess, type LocalPimExec, type ReadLocalPimInput } from './read'
// The access reply is the schema's result. A missing confirmation is denied inside requestLocalPimAccess.

export interface LocalPimIpcDeps {
  assertMainWindow(event: IpcMainInvokeEvent): void
  enabled(): boolean
  platform: NodeJS.Platform
  exec: LocalPimExec
  systemRoot?: string
}

function hostPlatform(platform: NodeJS.Platform): ReadLocalPimInput['platform'] {
  if (platform === 'darwin' || platform === 'win32') return platform
  return 'other'
}

/** Read handlers. They do not log titles. Access is requested only when the payload says the person confirmed. */
export function registerLocalPimIpc(ipcMain: Pick<IpcMain, 'handle'>, deps: LocalPimIpcDeps): void {
  ipcMain.handle(LOCAL_PIM_IPC.read, async (event: IpcMainInvokeEvent): Promise<LocalPimSnapshot> => {
    deps.assertMainWindow(event)
    return readLocalPim({
      enabled: deps.enabled(),
      platform: hostPlatform(deps.platform),
      exec: deps.exec,
      systemRoot: deps.systemRoot
    })
  })

  ipcMain.handle(
    LOCAL_PIM_IPC.requestAccess,
    async (event: IpcMainInvokeEvent, raw: unknown): Promise<LocalPimAccessResult> => {
      deps.assertMainWindow(event)
      const confirmed = Boolean(raw && typeof raw === 'object' && (raw as { confirmed?: unknown }).confirmed === true)
      return requestLocalPimAccess({
        platform: hostPlatform(deps.platform),
        exec: deps.exec,
        confirmed,
        enabled: deps.enabled()
      })
    }
  )
}
