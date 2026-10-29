import type { IpcRenderer } from 'electron'
import { HOME_IPC } from '../shared/home'

/**
 * The overlay's only Home capability (G51): ask main to open Home, or focus it when it is open. Main checks the
 * overlay's top frame and answers false when Home cannot open yet (onboarding not done) or on any failure.
 */
export function createHomeOpenPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): { openHome(): Promise<boolean> } {
  return {
    openHome: async () => {
      try {
        return (await ipc.invoke(HOME_IPC.open)) === true
      } catch {
        return false
      }
    }
  }
}
