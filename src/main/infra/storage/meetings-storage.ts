import { resolve } from 'node:path'
import type { ContentPresence, DatalessDetector } from './dataless'
import { createStorageGateway, poolAdmission, type FileClass, type StorageFs, type StorageGateway } from './gateway'

const CLASSIFY_BATCH = 1_000
/** How long one classifyAll may go on asking again. What a slow folder has not answered by then stays open, so a
 *  list that cannot be complete still arrives. */
const RETRY_FOR_MS = 12_000
/** Asks in a row that settle no file before the rest is left as it is. */
const MAX_MISSES = 3

/** One gateway per resolved root, so two spellings of one folder share its caches. */
let gateways = new Map<string, StorageGateway>()
let testStorageOptions: { detector?: DatalessDetector; fs?: StorageFs; poolSize?: number } | undefined
/** Every gateway's fs calls run under this one cap: the roots share the process's libuv pool. */
let admission = poolAdmission()

export function storageAt(root: string): StorageGateway {
  const key = resolve(root)
  const existing = gateways.get(key)
  if (existing) return existing
  const gateway = createStorageGateway({ root: () => root, ...testStorageOptions, admission })
  gateways.set(key, gateway)
  return gateway
}

/** Classes every file, in the given order: on a slow folder the first ones get the time there is. */
export async function classifyAll(
  gateway: StorageGateway,
  relPaths: readonly string[]
): Promise<Map<string, FileClass>> {
  const classes = new Map<string, FileClass>()
  const retryUntil = performance.now() + RETRY_FOR_MS
  for (let start = 0; start < relPaths.length; start += CLASSIFY_BATCH) {
    await classifyBatch(gateway, relPaths.slice(start, start + CLASSIFY_BATCH), classes, retryUntil)
  }
  return classes
}

/** Classes one batch into `classes`, then asks again about files left 'unknown' or 'degraded' (no time or no
 *  room) for as long as that settles files, and not past `retryUntil`. */
async function classifyBatch(
  gateway: StorageGateway,
  batch: readonly string[],
  classes: Map<string, FileClass>,
  retryUntil: number
): Promise<void> {
  const is = (rel: string, ...statuses: Array<FileClass['status']>): boolean =>
    statuses.includes(classes.get(rel)?.status as FileClass['status'])
  const open = (rel: string): boolean => is(rel, 'unknown', 'degraded')
  /** Asks once. The disk answered for `looked` files, whether or not the cloud check did. */
  const ask = async (rels: readonly string[]) => {
    for (const [rel, fileClass] of await gateway.classify(rels)) classes.set(rel, fileClass)
    const looked = rels.filter((rel) => !is(rel, 'degraded', 'timeout', 'aborted'))
    return {
      looked: looked.length,
      settled: looked.filter((rel) => !open(rel)).length,
      cut: rels.some((rel) => is(rel, 'degraded')),
      aborted: rels.some((rel) => is(rel, 'aborted'))
    }
  }

  const first = await ask(batch)
  // Nothing looked at is a stalled folder: asking again would only wait again.
  if (first.looked === 0 || first.aborted) return
  // A batch cut short goes on in halves of what fit, so the cloud check still has time to answer.
  let size = first.cut ? Math.max(1, first.looked >> 1) : batch.length
  // A batch that was not cut short is asked once more: a cloud check that was slow to start has its answer by then.
  let misses = first.cut ? 0 : MAX_MISSES - 1
  // That one ask is due however late it is: without it a whole batch of local files stays open.
  let due = !first.cut
  for (let again = batch.filter(open); again.length > 0; again = batch.filter(open)) {
    for (let from = 0; from < again.length; ) {
      if (!due && performance.now() >= retryUntil) return
      due = false
      const chunk = again.slice(from, from + size)
      const { looked, settled, aborted } = await ask(chunk)
      if (looked === 0 || aborted) return
      if (settled > 0) misses = 0
      else if (++misses === MAX_MISSES) return
      else if (size > 1) {
        // Still too many for one deadline: the same files again, half as many.
        size >>= 1
        continue
      }
      from += chunk.length
    }
  }
}

const EVERY_FILE_LOCAL: DatalessDetector = {
  classify: async (files) => new Map(files.map((file): [string, ContentPresence] => [file.path, 'local']))
}

export function useStorageForTests(
  options: { detector?: DatalessDetector; fs?: StorageFs; poolSize?: number } = {}
): void {
  testStorageOptions = {
    detector: options.detector ?? EVERY_FILE_LOCAL,
    ...(options.fs ? { fs: options.fs } : {}),
    ...(options.poolSize !== undefined ? { poolSize: options.poolSize } : {})
  }
  gateways = new Map()
  admission = poolAdmission(options.poolSize)
}
