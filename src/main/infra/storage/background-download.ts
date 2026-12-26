/**
 * Cloud-only files that the app needs itself (the name map, the lint, the count of past calls, the index), downloaded
 * one at a time for the whole app.
 *
 * A download holds one of the few disk permits (gateway.ts) until the provider answers, for minutes when offline.
 * Several at once would hold them all, and History and the person's questions would wait behind them. The person's own
 * open of a meeting does not come through here.
 */
import { setTimeout as pause } from 'node:timers/promises'
import { mapWithConcurrency } from '../concurrency'
import {
  isClosedFile,
  type ClassifiedReadEntry,
  type ContentVersion,
  type FileClass,
  type ReadResult,
  type StorageGateway
} from './gateway'

export interface DownloadOptions {
  /** Ahead of every download that has not begun. */
  first?: boolean
  maxBytes?: number
}

const waiting: Array<() => Promise<void>> = []
let busy = false
/** A download that was given up on is still running and still holds its permit. */
let stuck = false

async function download(gateway: StorageGateway, relPath: string, maxBytes?: number): Promise<ReadResult> {
  if (stuck) return { status: 'timeout' }
  return gateway.read(relPath, {
    hydrate: true,
    maxBytes,
    onProgress: (progress) => {
      if (progress.state !== 'failed') return
      stuck = true
      void progress.settled.then(() => {
        stuck = false
      })
    }
  })
}

async function downloadInTurn(): Promise<void> {
  if (busy) return
  busy = true
  for (let next = waiting.shift(); next; next = waiting.shift()) await next()
  busy = false
}

/** The file's bytes. 'timeout' at once while an earlier download is still stuck. */
export function readDownloading(
  gateway: StorageGateway,
  relPath: string,
  { first = false, maxBytes }: DownloadOptions = {}
): Promise<ReadResult> {
  return new Promise((resolve, reject) => {
    const turn = (): Promise<void> => download(gateway, relPath, maxBytes).then(resolve, reject)
    if (first) waiting.unshift(turn)
    else waiting.push(turn)
    void downloadInTurn()
  })
}

/** How long an answer somebody is waiting for waits for a download. */
const MOMENT_MS = 2_000

interface Fetch {
  used: Promise<unknown>
  moment: Promise<null>
}
/** What is being fetched for an answer, by version of the file: once, however many wait for it. */
const fetches = new WeakMap<StorageGateway, Map<string, Fetch>>()

/**
 * What `use` makes of one of the app's own files that is not known to be on this device, also because that check itself
 * fails. An answer somebody is waiting for waits a moment, counted from the start of the fetch, and gets null then. The
 * fetch goes on, so `use` has to keep what it makes: it is there for the next answer.
 */
export function fetchForAnswer<T>(
  gateway: StorageGateway,
  relPath: string,
  { mtimeMs, size }: ContentVersion,
  use: (read: ReadResult) => T | Promise<T>
): Promise<T | null> {
  const running = fetches.get(gateway) ?? new Map<string, Fetch>()
  fetches.set(gateway, running)
  const key = `${relPath}|${mtimeMs}|${size}`
  let fetch = running.get(key)
  if (!fetch) {
    const used = readDownloading(gateway, relPath, { first: true }).then(use)
    fetch = { used, moment: pause(MOMENT_MS, null, { ref: false }) }
    running.set(key, fetch)
    const ended = (): void => void running.delete(key)
    used.then(ended, ended)
  }
  return Promise.race([fetch.used as Promise<T>, fetch.moment])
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
  status: FileClass['status'],
  options: DownloadOptions = {}
): Promise<ReadResult> {
  const read = (again: boolean): Promise<ReadResult> =>
    status === 'ok'
      ? gateway.read(relPath, { again, maxBytes: options.maxBytes })
      : readDownloading(gateway, relPath, options)
  const first = await read(false)
  if (!isClosedFile(first)) return first
  await pause(REFUSAL_PASSES_MS)
  return read(true)
}

const isTransientRefusal = (result: ReadResult): boolean =>
  result.status === 'unavailable' && (result.code === 'EACCES' || result.code === 'EPERM')

/**
 * Batched equivalent of `readClassed`: routes already-classified local ('ok') files through `gateway.readBatch`
 * so parent directories resolve once per batch instead of stat+realpath per file (with a single retry after
 * REFUSAL_PASSES_MS for transient Windows file-replace locks), while cloud-only entries still download one at a time.
 */
export async function readClassedBatch(
  gateway: StorageGateway,
  entries: readonly { relPath: string; fileClass: FileClass }[],
  options: { concurrency?: number; maxBytes?: number } = {}
): Promise<ReadResult[]> {
  if (entries.length === 0) return []
  const concurrency = options.concurrency ?? 16
  if (!gateway.readBatch) {
    const results = await mapWithConcurrency(entries, concurrency, ({ relPath, fileClass }) =>
      readClassed(gateway, relPath, fileClass.status, { maxBytes: options.maxBytes })
    )
    return results.map((r) => r ?? { status: 'aborted' })
  }
  const out = new Array<ReadResult>(entries.length)
  const localIndices: number[] = []
  const localEntries: ClassifiedReadEntry[] = []
  const cloudIndices: number[] = []
  entries.forEach((entry, i) => {
    if (entry.fileClass.status === 'ok') {
      localIndices.push(i)
      localEntries.push({ relPath: entry.relPath, fileClass: entry.fileClass })
    } else {
      cloudIndices.push(i)
    }
  })
  if (localEntries.length > 0) {
    const first = await gateway.readBatch(localEntries, options)
    const retryIndices: number[] = []
    for (let j = 0; j < first.length; j++) {
      out[localIndices[j]!] = first[j]!
      if (isTransientRefusal(first[j]!)) retryIndices.push(j)
    }
    if (retryIndices.length > 0) {
      await pause(REFUSAL_PASSES_MS)
      for (const j of retryIndices) {
        out[localIndices[j]!] = await gateway.read(localEntries[j]!.relPath, {
          again: true,
          maxBytes: options.maxBytes
        })
      }
    }
  }
  if (cloudIndices.length > 0) {
    await mapWithConcurrency(cloudIndices, concurrency, async (i) => {
      const entry = entries[i]!
      out[i] = await readClassed(gateway, entry.relPath, entry.fileClass.status, { maxBytes: options.maxBytes })
    })
  }
  return out
}
