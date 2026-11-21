import type { IpcRenderer } from 'electron'
import {
  LOCAL_PIM_IPC,
  LocalPimAccessSchema,
  LocalPimSnapshotSchema,
  localPimSnapshot,
  type LocalPimAccessResult,
  type LocalPimSnapshot
} from '../shared/local-pim'

const DENIED: LocalPimAccessResult = { agenda: 'denied', tasks: 'denied' }

/**
 * `window.toto.localPim`. `read` never raises a system prompt. `requestAccess` is the only call that can,
 * and it always sends an explicit confirmation because the button is the only caller.
 * A reply that is not the schema becomes the error snapshot. Extra fields are dropped.
 */
export function createLocalPimPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  localPim: {
    read(): Promise<LocalPimSnapshot>
    requestAccess(): Promise<LocalPimAccessResult>
  }
} {
  return {
    localPim: {
      async read() {
        try {
          const parsed = LocalPimSnapshotSchema.safeParse(await ipc.invoke(LOCAL_PIM_IPC.read))
          return parsed.success ? parsed.data : localPimSnapshot('error')
        } catch {
          return localPimSnapshot('error')
        }
      },
      async requestAccess() {
        try {
          const parsed = LocalPimAccessSchema.safeParse(
            await ipc.invoke(LOCAL_PIM_IPC.requestAccess, { confirmed: true })
          )
          return parsed.success ? parsed.data : DENIED
        } catch {
          return DENIED
        }
      }
    }
  }
}
