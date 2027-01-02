import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import {
  COMPANY_IPC,
  CompanyPairPayloadSchema,
  CompanyUndoPayloadSchema,
  type CompanyActionResult
} from '@shared/company-suggestion-ipc'
import { getSettings } from '../store'
import { auditLog } from '../logger'
import { keepApart, mergeSuggested, undoMerge } from '../brain/company-suggestions'
import { markBrainChanged } from '../brain/ingest'

export interface CompanySuggestionIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  /** Mantu Intelligence window or the overlay (throws for any other sender). */
  assertBrainReader: (event: IpcMainInvokeEvent) => void
  requireAuth: () => boolean
}

/**
 * The dashboard's answers to a suggested duplicate. It cannot merge anything main did not suggest, nor undo a merge
 * it did not make, so this is no wider than the field accept/dismiss channel.
 */
export function registerCompanySuggestionIpc(deps: CompanySuggestionIpcDeps): void {
  const handle = <T>(
    channel: string,
    schema: { safeParse: (raw: unknown) => { success: true; data: T } | { success: false } },
    act: (payload: T) => Promise<CompanyActionResult>,
    event: 'brain.entity.merged' | 'brain.entity.unmerged' | null
  ): void => {
    deps.ipcMain.handle(channel, async (e, raw): Promise<CompanyActionResult> => {
      deps.assertBrainReader(e)
      if (!deps.requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
      const parsed = schema.safeParse(raw)
      if (!parsed.success) return { ok: false, error: 'Invalid request.' }
      const result = await act(parsed.data)
      if (result.ok) {
        await markBrainChanged(getSettings())
        if (event) auditLog(event, { kind: 'account' })
      }
      return result
    })
  }
  handle(
    COMPANY_IPC.merge,
    CompanyPairPayloadSchema,
    (p) => mergeSuggested(getSettings(), p.fromId, p.intoId),
    'brain.entity.merged'
  )
  handle(COMPANY_IPC.keepApart, CompanyPairPayloadSchema, (p) => keepApart(getSettings(), p.fromId, p.intoId), null)
  handle(COMPANY_IPC.undo, CompanyUndoPayloadSchema, (p) => undoMerge(getSettings(), p.seq), 'brain.entity.unmerged')
}
