import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { IPC, ImportDecoderChunkSchema } from '@shared/ipc'
import type { ImportJobManager } from '../import-jobs'

export interface ImportDecoderIpcDeps {
  ipcMain: IpcMain
  assertDecoderSender: (event: IpcMainInvokeEvent) => void
  getDecoderJobId: () => string | null
  getImportJobs: () => ImportJobManager | null
}

export function registerImportDecoderIpc(deps: ImportDecoderIpcDeps): void {
  const { ipcMain, assertDecoderSender, getDecoderJobId, getImportJobs } = deps

  ipcMain.handle(IPC.importDecoderChunk, async (e, raw) => {
    assertDecoderSender(e)
    const parsed = ImportDecoderChunkSchema.parse(raw)
    const importJobs = getImportJobs()
    if (parsed.jobId !== getDecoderJobId() || !importJobs) throw new Error('Import decoder job mismatch.')
    await importJobs.acceptDecodedChunk(parsed.jobId, parsed.seq, parsed.totalChunks, parsed.samples)
  })
}
