/** The delete-everything run, owned by main; channels kept out of ipc.ts so that file does not grow. */
export const RECALL_DELETE_ALL_IPC = {
  /** Renderer to main: where the run stands. */
  status: 'recall:deleteAll:status',
  /** Main to renderer: the run moved. */
  changed: 'recall:deleteAll:changed'
} as const

export interface RecallDeleteAllResult {
  ok: boolean
  deleted: number
  failed?: string[]
  skipped?: string[]
  error?: string
}

export type RecallDeleteAllRun =
  | { phase: 'idle' }
  | { phase: 'running' }
  | { phase: 'done'; result: RecallDeleteAllResult }

/** The status read's answer: the run, or the sign-in refusal every recall channel gives when signed out. */
export type RecallDeleteAllStatusReply = RecallDeleteAllRun | { ok: false; error: string }
