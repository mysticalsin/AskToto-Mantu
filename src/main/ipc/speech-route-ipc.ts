import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { SPEECH_ROUTE_IPC, SpeechRouteSwitchedSchema } from '@shared/speech-route'
import { recordSpeechRouteSwitch } from '../features/meetings/speech-route-store'

interface SpeechRouteIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle' | 'removeHandler'>
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  /** Closed words only: from, to, phase and an eligible refusal code. Never text, a path or a name. */
  audit: (
    event: 'speech.route.fallback',
    detail: { from: 'cloud'; to: 'parakeet'; phase: 'start' | 'mid'; code: string }
  ) => void
}

/**
 * The renderer's one report that a meeting continued on the on-device backup (LS-2, S8). Main validates the closed
 * vocabulary, writes the content-free audit record and remembers the route so the saved meeting carries it. It
 * answers a plain boolean and does nothing else: it cannot start, stop or change a meeting.
 */
export function registerSpeechRouteIpc(deps: SpeechRouteIpcDependencies): () => void {
  deps.ipcMain.handle(SPEECH_ROUTE_IPC.switched, (event, raw): boolean => {
    deps.assertMainWindow(event)
    const parsed = SpeechRouteSwitchedSchema.safeParse(raw)
    if (!parsed.success) return false
    const { startedAt, phase, code, fromMs } = parsed.data
    try {
      deps.audit('speech.route.fallback', { from: 'cloud', to: 'parakeet', phase, code })
    } catch {
      // The audit is best effort and never blocks the meeting.
    }
    if (startedAt !== undefined) recordSpeechRouteSwitch(startedAt, phase === 'start' ? 0 : fromMs)
    return true
  })
  return () => {
    try {
      deps.ipcMain.removeHandler(SPEECH_ROUTE_IPC.switched)
    } catch {
      // Already absent on shutdown.
    }
  }
}
