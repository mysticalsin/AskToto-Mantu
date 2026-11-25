/**
 * ai-clis-ipc.ts: the two IPC calls behind the one "Connect your AI" card. `detect` is the read-only sweep;
 * `connect` runs it, connects every signed-in tool and picks the best (see main/ai-cli-detect.ts). Both check
 * their sender; neither takes an argument, so the renderer cannot name a binary or a path.
 */
import { ipcMain } from 'electron'
import { AI_CLIS_IPC } from '@shared/ai-clis'
import { checkCliSession, resolveBin } from '../cli'
import { connectAiClis, detectAiClis } from '../ai-cli-detect'
import { getAllowedProviders, getSettings, setSettings } from '../store'

type AssertMainWindow = (event: Electron.IpcMainInvokeEvent) => void

const detect = () => detectAiClis({ resolveBin, probe: checkCliSession })

export function registerAiClisIpc(assertMainWindow: AssertMainWindow): void {
  ipcMain.handle(AI_CLIS_IPC.detect, async (e) => {
    assertMainWindow(e)
    return await detect()
  })
  ipcMain.handle(AI_CLIS_IPC.connect, async (e) => {
    assertMainWindow(e)
    return await connectAiClis({
      detect,
      read: () => {
        const s = getSettings()
        return { cliConnected: s.cliConnected, lastClickedCli: s.lastClickedCli, provider: s.provider }
      },
      write: (patch) => void setSettings(patch),
      allowed: getAllowedProviders
    })
  })
}
