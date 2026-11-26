/**
 * receipt-file-io.ts: the file side of the computer-control receipt log (G39). One small JSON file per memory partition,
 * `<dir>/<partition>.json`, written through a temporary file and a rename so a crash leaves the old file or the new
 * one. The content is already content-free (see receipt-log.ts), so it is not sealed.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ComputerReceiptIo } from './receipt-log'

const PARTITION = /^(?:legacy|[0-9a-f]{24})$/

export function createFileReceiptIo(dir: string): ComputerReceiptIo {
  const fileFor = (partitionId: string): string => {
    if (!PARTITION.test(partitionId)) throw new Error('invalid memory partition')
    return join(dir, `${partitionId}.json`)
  }
  return {
    async read(partitionId) {
      try {
        return await readFile(fileFor(partitionId), 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
      }
    },
    async write(partitionId, text) {
      const target = fileFor(partitionId)
      const temp = `${target}.tmp`
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await writeFile(temp, text, { mode: 0o600 })
      await rename(temp, target)
    }
  }
}
