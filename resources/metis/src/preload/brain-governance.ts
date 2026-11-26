import type { IpcRenderer } from 'electron'
import { BRAIN_GOVERNANCE_IPC, type ForgetPersonViewResult } from '../shared/brain-governance-ipc'

/** Forget-a-person bridge for the overlay's record page. The payload is re-validated in main, which gates the sender. */
export function createBrainGovernancePreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  brainForgetPerson(id: string): Promise<ForgetPersonViewResult>
} {
  return {
    brainForgetPerson: (id) => ipc.invoke(BRAIN_GOVERNANCE_IPC.forgetPerson, { id })
  }
}
