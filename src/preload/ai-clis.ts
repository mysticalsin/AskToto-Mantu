import type { IpcRenderer } from 'electron'
import type { AiCliFound } from '../shared/ai-clis'
import type { CliProviderId } from '../shared/ask-routing'

/** The "Connect your AI" bridge. Channel names are literals equal to AI_CLIS_IPC (pinned by a test). */
export function createAiClisPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>) {
  return {
    /** Read-only sweep of the AI CLIs on this computer: installed, signed in. */
    aiClisDetect: (): Promise<AiCliFound[]> => ipc.invoke('aiClis:detect'),
    /** Sweep, connect every signed-in tool and pick the best one. */
    aiClisConnect: (): Promise<{ found: AiCliFound[]; selected: CliProviderId | null }> => ipc.invoke('aiClis:connect')
  }
}
