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

/** What a Settings pane needs from a finished run: counts and the sentence, never the file names the wipe touched. */
export interface RecallDeleteAllOutcome {
  ok: boolean
  deleted: number
  /** Files in the folder that are not Métis meetings and were left in place. */
  skipped: number
  error?: string
}

export function deleteAllOutcome(result: RecallDeleteAllResult): RecallDeleteAllOutcome {
  return {
    ok: result.ok,
    deleted: result.deleted,
    skipped: result.skipped?.length ?? 0,
    ...(result.error === undefined ? {} : { error: result.error })
  }
}

export type RecallDeleteAllRun =
  | { phase: 'idle' }
  | { phase: 'running' }
  | { phase: 'done'; result: RecallDeleteAllOutcome }

/** The status read's answer: the run, or the sign-in refusal every recall channel gives when signed out. */
export type RecallDeleteAllStatusReply = RecallDeleteAllRun | { ok: false; error: string }
