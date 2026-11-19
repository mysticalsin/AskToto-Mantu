import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { SPEAKER_IDENTITY_IPC } from '@shared/speaker-identity-ipc'
import type { SpeakerIdentityService } from '../features/speaker-identity/service'

export interface SpeakerIdentityIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  /** The overlay's main-window top-frame gate (throws for any other sender). */
  assertMainWindow(event: IpcMainInvokeEvent): void
  requireAuth(): boolean
  service: SpeakerIdentityService
}

/** Seam: registers the five channels; none of them does anything yet. */
export function registerSpeakerIdentityIpc(deps: SpeakerIdentityIpcDeps): void {
  for (const channel of Object.values(SPEAKER_IDENTITY_IPC)) deps.ipcMain.handle(channel, async () => undefined)
}
