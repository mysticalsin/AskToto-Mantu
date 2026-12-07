import { IPC } from '@shared/ipc'
import type { ExplicitLocalModelSettingsSnapshot } from '../local-model-provisioning'

type LocalModelEnsureEvent = Electron.IpcMainInvokeEvent
type LocalModelEnsureIpcMain = Pick<Electron.IpcMain, 'handle'>

/**
 * Register the explicit local-model request at the IPC boundary. Local AI is removed from the product, so the
 * request is acknowledged for the main window and refused: nothing is read, admitted or downloaded.
 */
export function registerExplicitLocalModelEnsure(options: {
  ipcMain: LocalModelEnsureIpcMain
  assertMainWindow: (event: LocalModelEnsureEvent) => void
  runtimeAvailable: () => Promise<boolean>
  captureActive: () => boolean
  captureIdentity: () => string
  localModelIdentity: () => string
  currentModelPolicyIdentity: () => string
  readSettings: () => Promise<ExplicitLocalModelSettingsSnapshot>
  ensure: (modelId: string, authorized: () => Promise<boolean>, validateCurrent: () => boolean) => Promise<boolean>
  onReady: () => void
  onFailure: (error: unknown) => void
}): void {
  options.ipcMain.handle(IPC.localModelsEnsure, async (event) => {
    options.assertMainWindow(event)
    return { ok: false }
  })
}
