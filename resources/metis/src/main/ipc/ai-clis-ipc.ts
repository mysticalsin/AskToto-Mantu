/**
 * ai-clis-ipc.ts: the two IPC calls behind the one "Connect your AI" card. `detect` is the read-only sweep;
 * `connect` runs it, connects every signed-in tool and picks the best (see main/ai-cli-detect.ts). Both check
 * their sender; neither takes an argument, so the renderer cannot name a binary or a path.
 */
import { ipcMain } from 'electron'
import { AI_CLIS_IPC } from '@shared/ai-clis'
import { requireAuth } from '../auth'
import { checkCliSession, cliEnv, resolveBin, resolveSpawnTarget } from '../cli'
import { connectAiClis, detectAiClis } from '../ai-cli-detect'
import { execFileNoShellOutput } from '../infra/process/exec-file'
import { getAllowedProviders, getSettings, setSettings } from '../store'

type AssertMainWindow = (event: Electron.IpcMainInvokeEvent) => void

/** A detect-only tool's status command: fixed argv from AI_CLI_TOOLS, no shell, 8 s, the scrubbed CLI environment. */
async function runStatus(bin: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  const abs = await resolveBin(bin)
  if (!abs) return { stdout: '', stderr: '' }
  const target = resolveSpawnTarget(abs, args)
  return await new Promise((resolve) =>
    execFileNoShellOutput(
      target.command,
      target.args,
      { shell: false, timeout: 8_000, windowsHide: true, env: { ...cliEnv('gemini-cli'), ...target.env } },
      (_error, stdout, stderr) => resolve({ stdout, stderr })
    )
  )
}

const detect = () => detectAiClis({ resolveBin, probe: checkCliSession, runStatus })

export function registerAiClisIpc(assertMainWindow: AssertMainWindow): void {
  ipcMain.handle(AI_CLIS_IPC.detect, async (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return [] // like every other CLI handler: nothing is spawned for a signed-out seat
    return await detect()
  })
  ipcMain.handle(AI_CLIS_IPC.connect, async (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return { found: [], selected: null }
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
