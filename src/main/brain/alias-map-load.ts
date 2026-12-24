/**
 * readAliasMap (corrections.ts) without stopping the app: the same map, read through the storage gateway.
 *
 * What each entity file says for the map is remembered per file version, so only changed files are read again.
 * A file the disk gave no answer for is not a missing file: the map is incomplete then. A caller that writes gets none,
 * because it would otherwise make a second record for a known one; a removal goes by what there is. A damaged or
 * undecryptable file, or one that may not be read here, is skipped, as in readAliasMap.
 */
import { basename, join } from 'node:path'
import type { EntityKind } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import { mapWithConcurrency } from '../infra/concurrency'
import { readClassed } from '../infra/storage/background-download'
import { isClosedFile, type FileClass, type ReadResult } from '../infra/storage/gateway'
import { classifyAll, storageAt } from '../infra/storage/meetings-storage'
import { assertMemoryOpen, currentPartitionId, runInPartition } from '../memory-partition/memory-access'
import { decodeSavedResult, resolveMeetingsFolder } from '../transcripts'
import { entityAliasMap } from './alias-map-cache'
import { brainRelDir } from './brain-root'
import {
  aliasMapFromJournal,
  isConflictCopyName,
  journalFrom,
  parseJournalBytes,
  type AliasMap,
  type ParsedJournalFile
} from './corrections'
import { brainWriteGeneration } from './store'

const KINDS: readonly EntityKind[] = ['person', 'account', 'deal']
const JOURNAL = 'corrections.json'
const READS_AT_ONCE = 16
/** A sibling device can sync files in behind this process (as in alias-map-cache.ts). */
const MAX_AGE_MS = 5_000

export const NAMES_UNANSWERED = 'The knowledge store did not answer, so names could not be matched. Try again.'

export class AliasMapUnavailableError extends Error {
  constructor() {
    super(NAMES_UNANSWERED)
    this.name = 'AliasMapUnavailableError'
  }
}

/** `complete` is false while a file gave no answer: it may hold a name that is not in the map. */
interface Names {
  map: AliasMap
  complete: boolean
}

/** Absolute path -> the fields of that file version the map is built from. */
const remembered = new Map<string, { version: string; raw: unknown }>()
/** `until`: never while it is being built, so a slow build is not started a second time. */
let shared: { key: string; until: number; build: Promise<Names> } | null = null

export async function loadAliasMap(s: Settings): Promise<AliasMap> {
  const { map, complete } = await aliasMapForRemoval(s)
  if (!complete) throw new AliasMapUnavailableError()
  return map
}

/** For a removal, which no other file's silence may hold back: the names of the records that can be read. */
export async function aliasMapForRemoval(s: Settings): Promise<Names> {
  const folder = resolveMeetingsFolder(s)
  const root = brainRelDir()
  const key = `${join(folder, root)}|${brainWriteGeneration()}`
  if (!shared || shared.key !== key || Date.now() > shared.until) {
    const partitionId = currentPartitionId()
    // Pinned: an owner switch or a purge while the files were being read fails the load instead of answering.
    const build = partitionId
      ? runInPartition(partitionId, () =>
          read(folder, root).then((names) => {
            assertMemoryOpen()
            return names
          })
        )
      : read(folder, root)
    const mine = { key, until: Infinity, build }
    shared = mine
    build.then(
      ({ complete }) => {
        mine.until = complete ? Date.now() + MAX_AGE_MS : 0 // the next caller asks the silent file again
      },
      () => {
        if (shared === mine) shared = null
      }
    )
  }
  const { map, complete } = await shared.build
  // A copy: the map is a plain Map and some callers add to it.
  return { map: new Map(map), complete }
}

async function read(folder: string, root: string): Promise<Names> {
  const gateway = storageAt(folder)
  let complete = true
  const names = async (rel: string): Promise<string[]> => {
    const listing = await gateway.list(rel)
    if (listing.status === 'ok') return listing.names
    if (listing.status !== 'missing') complete = false
    return []
  }
  const rootNames = await names(root)
  const copies = rootNames.filter(isConflictCopyName).sort()
  const journals = [...(rootNames.includes(JOURNAL) ? [JOURNAL] : []), ...copies]
  const slugs = new Map<EntityKind, string[]>()
  for (const kind of KINDS) {
    const files = await names(join(root, 'entities', kind))
    slugs.set(
      kind,
      files
        .filter((f) => f.endsWith('.json'))
        .map((f) => basename(f, '.json'))
        .sort()
    )
  }
  const entities = KINDS.flatMap((kind) =>
    (slugs.get(kind) ?? []).map((slug) => ({
      id: `${kind}/${slug}`,
      rel: join(root, 'entities', kind, `${slug}.json`)
    }))
  )
  const classes = await classifyAll(gateway, [
    ...journals.map((name) => join(root, name)),
    ...entities.map((e) => e.rel)
  ])

  /** The disk ran out of time: reading on would only wait again for every file. */
  let stalled = false
  /** No file, or one that may not be read here, leaves nothing to wait for. Anything else is no answer. */
  const nothing = (answer: FileClass | ReadResult | undefined): null => {
    if (!answer || (answer.status !== 'missing' && !isClosedFile(answer))) complete = false
    if (answer?.status === 'timeout' || answer?.status === 'degraded') stalled = true
    return null
  }
  const bytesOf = async (rel: string, fileClass: FileClass | undefined): Promise<Buffer | null> => {
    if (!fileClass || !('version' in fileClass)) return nothing(fileClass)
    if (!fileClass.isRegular || stalled) return null
    // A cloud-only file is downloaded, as the synchronous read does.
    const read = await readClassed(gateway, rel, fileClass.status)
    return read.status === 'ok' ? read.bytes : nothing(read)
  }

  // Started first: a record that runs out of time must not leave a removal without every rename and merge.
  const readingJournals = Promise.all(
    journals.map(async (name) => {
      const rel = join(root, name)
      const bytes = await bytesOf(rel, classes.get(rel))
      return { name, file: bytes && parseJournalBytes(bytes, join(folder, rel)) }
    })
  )
  const raws = new Map<string, unknown>()
  await mapWithConcurrency(entities, READS_AT_ONCE, async ({ id, rel }) => {
    const path = join(folder, rel)
    const fileClass = classes.get(rel)
    const version =
      fileClass && 'version' in fileClass
        ? `${fileClass.version.size}:${fileClass.version.mtimeMs}:${fileClass.version.ctimeMs}`
        : null
    const hit = remembered.get(path)
    if (hit && hit.version === version) {
      raws.set(id, hit.raw)
      return
    }
    remembered.delete(path)
    const bytes = await bytesOf(rel, fileClass)
    if (!bytes) return
    let raw: unknown
    try {
      const decoded = decodeSavedResult(bytes)
      if (!decoded.ok) return
      const file = JSON.parse(decoded.text) as Record<string, unknown> | null
      raw = file && { id: file.id, merged_into: file.merged_into, name: file.name, aliases: file.aliases }
    } catch {
      return
    }
    raws.set(id, raw)
    if (version !== null) remembered.set(path, { version, raw })
  })

  let primary: ParsedJournalFile = { status: 'absent' }
  const siblings: Array<[string, ParsedJournalFile]> = []
  for (const { name, file } of await readingJournals) {
    if (!file) continue
    if (name === JOURNAL) primary = file
    else siblings.push([name, file])
  }

  const map = entityAliasMap(
    (kind) => slugs.get(kind) ?? [],
    (kind, slug) => raws.get(`${kind}/${slug}`) ?? null
  )
  for (const [k, v] of aliasMapFromJournal(journalFrom(primary, siblings))) map.set(k, v)
  return { map, complete }
}
