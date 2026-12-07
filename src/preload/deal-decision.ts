import type { IpcRenderer } from 'electron'
import { IPC } from '../shared/ipc'
import type { DealDecisionInput } from '../shared/brain-decision'

/** Deal decision bridge for the Brain view: record how a deal ended, or clear it with null. Main re-validates,
 *  stamps `at`, and resolves the deal's display name to its entity id. */
export function createDealDecisionPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  brainSetDealDecision(dealSlug: string, decision: DealDecisionInput | null): Promise<{ ok: boolean; error?: string }>
} {
  return {
    brainSetDealDecision: (dealSlug, decision) => ipc.invoke(IPC.brainSetDealDecision, { dealSlug, decision })
  }
}
