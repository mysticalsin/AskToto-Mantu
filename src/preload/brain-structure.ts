import type { IpcRenderer } from 'electron'
import { BRAIN_STRUCTURE_IPC, type BrainStructureRequest, type BrainStructureView } from '../shared/brain-structure'

export function createBrainStructurePreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  brainStructure(request: BrainStructureRequest): Promise<BrainStructureView>
} {
  return {
    brainStructure: (request) => ipc.invoke(BRAIN_STRUCTURE_IPC, request)
  }
}
