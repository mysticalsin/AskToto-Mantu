/**
 * Cloud-only files that background work needs (the name map, the lint, the count of past calls), downloaded one at a
 * time for the whole app.
 *
 * A download holds one of the few disk permits (gateway.ts) until the provider answers, for minutes when offline.
 * Several at once would hold them all, and History and the person's questions would wait behind them. The person's own
 * open of a meeting does not come through here.
 */
import { setTimeout as pause } from 'node:timers/promises'
import { isClosedFile, type FileClass, type ReadResult, type StorageGateway } from './gateway'

let last: Promise<unknown> = Promise.resolve()
/** A download that was given up on is still running and still holds its permit. */
let stuck = false

/** The file's bytes. 'timeout' at once while an earlier download is still stuck. */
export function readDownloading(gateway: StorageGateway, relPath: string): Promise<ReadResult> {
  const read = last.then(async (): Promise<ReadResult> => {
    if (stuck) return { status: 'timeout' }
    return gateway.read(relPath, {
      hydrate: true,
      onProgress: (progress) => {
        if (progress.state !== 'failed') return
        stuck = true
        void progress.settled.then(() => {
          stuck = false
        })
      }
    })
  })
  last = read.catch(() => undefined)
  return read
}

/** How long a refusal gets to pass. */
const REFUSAL_PASSES_MS = 100

/**
 * The bytes of a file of this class, downloaded when they are only in the cloud. For a reader that passes over a file it
 * may not read: a refusal is believed at the second look, since Windows also refuses one that is just being replaced.
 */
export async function readClassed(
  gateway: StorageGateway,
  relPath: string,
  status: FileClass['status']
): Promise<ReadResult> {
  const read = (again: boolean): Promise<ReadResult> =>
    status === 'ok' ? gateway.read(relPath, { again }) : readDownloading(gateway, relPath)
  const first = await read(false)
  if (!isClosedFile(first)) return first
  await pause(REFUSAL_PASSES_MS)
  return read(true)
}
