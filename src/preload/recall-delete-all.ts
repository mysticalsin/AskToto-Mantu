import type { IpcRenderer } from 'electron'
import {
  RECALL_DELETE_ALL_IPC,
  type RecallDeleteAllRun,
  type RecallDeleteAllStatusReply
} from '../shared/contracts/recall-delete-all'

type Unsub = () => void

/** Delete-everything bridge: read where main's run stands, and hear each move, so a pane opened mid-run follows it. */
export function createRecallDeleteAllPreloadApi(ipc: Pick<IpcRenderer, 'on' | 'removeListener' | 'invoke'>): {
  recallDeleteAllStatus(): Promise<RecallDeleteAllStatusReply>
  onRecallDeleteAllChanged(cb: (run: RecallDeleteAllRun) => void): Unsub
} {
  return {
    recallDeleteAllStatus: () => ipc.invoke(RECALL_DELETE_ALL_IPC.status),
    onRecallDeleteAllChanged: (cb) => {
      const handler = (_e: unknown, run: RecallDeleteAllRun): void => cb(run)
      ipc.on(RECALL_DELETE_ALL_IPC.changed, handler)
      return () => ipc.removeListener(RECALL_DELETE_ALL_IPC.changed, handler)
    }
  }
}
