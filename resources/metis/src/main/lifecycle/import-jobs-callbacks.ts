import { stat } from 'node:fs/promises'
import type { ImportJob } from '../import-jobs'

export async function verifyImportSourceFile(job: ImportJob): Promise<void> {
  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(job.sourcePath)
  } catch {
    throw new Error('The selected recording is no longer available. Choose it again to restart the import.')
  }
  if (info.size !== job.sourceSizeBytes || info.mtimeMs !== job.sourceMtimeMs) {
    throw new Error('The selected recording changed after import started. Choose it again to restart.')
  }
}
