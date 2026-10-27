import type { IpcRenderer } from 'electron'
import { CALL_TYPE_IPC, type CallTypeListResult, type SetCallTypeResult } from '../shared/call-type-ipc'

/** Call-type bridge for History and Review: read every meeting's call type, change one. Payloads are re-validated in main. */
export function createCallTypePreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  callTypeList(): Promise<CallTypeListResult>
  callTypeSet(file: string, callType: string): Promise<SetCallTypeResult>
} {
  return {
    callTypeList: () => ipc.invoke(CALL_TYPE_IPC.list),
    callTypeSet: (file, callType) => ipc.invoke(CALL_TYPE_IPC.set, { file, callType })
  }
}
