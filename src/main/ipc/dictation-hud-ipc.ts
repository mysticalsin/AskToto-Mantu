/**
 * The one inbound channel of the dictation HUD (HUD -> main events: opened, frame, sealed, failed). The window module
 * decides who is trusted (its own top frame only); this file owns the registration and validates every payload with the
 * shared schema before anything downstream sees it. A malformed or untrusted event is dropped without a reply.
 */
import { ipcMain, type IpcMainEvent } from 'electron'
import { DICTATION_HUD_IPC, DictationHudEventSchema, type DictationHudEvent } from '@shared/dictation-hud'

export function registerDictationHudIpc(deps: {
  trusted(event: IpcMainEvent): boolean
  onEvent(event: DictationHudEvent): void
}): () => void {
  const handler = (event: IpcMainEvent, payload: unknown): void => {
    if (!deps.trusted(event)) return
    const parsed = DictationHudEventSchema.safeParse(payload)
    if (parsed.success) deps.onEvent(parsed.data)
  }
  ipcMain.on(DICTATION_HUD_IPC.event, handler)
  return () => void ipcMain.removeListener(DICTATION_HUD_IPC.event, handler)
}
