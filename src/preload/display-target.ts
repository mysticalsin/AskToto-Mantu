import type { IpcRenderer } from 'electron'
import { DISPLAY_TARGET_IPC, type DisplayChoices } from '../shared/display-target'

/** Settings' read of the connected displays, for the "Show Métis on" picker. */
export function createDisplayTargetPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  listDisplays(): Promise<DisplayChoices | null>
} {
  return {
    listDisplays: async () => {
      try {
        return (await ipc.invoke(DISPLAY_TARGET_IPC.list)) as DisplayChoices
      } catch {
        return null
      }
    }
  }
}
