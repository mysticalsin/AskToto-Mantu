import type { IpcRenderer } from 'electron'
import { SPEECH_ROUTE_IPC, SpeechRouteSwitchedSchema, type SpeechRouteSwitched } from '../shared/speech-route'

/**
 * The renderer's one report that a meeting continued on the on-device backup (LS-2, S8). The payload is validated here
 * against the same closed vocabulary main re-checks, and the call never throws: a refused or failed report simply returns
 * false, because the meeting itself must never depend on bookkeeping.
 */
export function createSpeechRoutePreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  speechRouteSwitched(report: SpeechRouteSwitched): Promise<boolean>
} {
  return {
    async speechRouteSwitched(report) {
      const parsed = SpeechRouteSwitchedSchema.safeParse(report)
      if (!parsed.success) return false
      try {
        return (await ipc.invoke(SPEECH_ROUTE_IPC.switched, parsed.data)) === true
      } catch {
        return false
      }
    }
  }
}
