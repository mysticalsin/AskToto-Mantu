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
const JOURNALS_AT_ONCE = 4
const RECORDS_AT_ONCE = 12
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
  const { map, complete } = await namesOf(s)
  if (!complete) throw new AliasMapUnavailableError()
  return map
}

/**
 * For a removal, which no other file's silence may hold back: the names of the records that can be read. It lists the
 * records itself, because a map built a moment ago does not show that the disk answers now.
 */
export const aliasMapForRemoval = (s: Settings): Promise<Names> => namesOf(s, true)

async function namesOf(s: Settings, fresh = false): Promise<Names> {
  const folder = resolveMeetingsFolder(s)
  const root = brainRelDir()
  const key = `${join(folder, root)}|${brainWriteGeneration()}`
  if (fresh || !shared || shared.key !== key || Date.now() > shared.until) {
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

  /** Once the disk ran out of time for one file, reading on would only wait again for every other. One reader for the
   *  journals and one for the records, so that the silence of one never hides what the others say. */
  const reader = (): ((rel: string) => Promise<Buffer | null>) => {
    let stalled = false
    /** No file, or one that may not be read here, leaves nothing to wait for. Anything else is no answer. */
    const nothing = (answer: FileClass | ReadResult | undefined): null => {
      if (!answer || (answer.status !== 'missing' && !isClosedFile(answer))) complete = false
      if (answer?.status === 'timeout' || answer?.status === 'degraded') stalled = true
      return null
    }
    return async (rel) => {
      const fileClass = classes.get(rel)
      if (!fileClass || !('version' in fileClass)) return nothing(fileClass)
      if (!fileClass.isRegular || stalled) return null
      // A cloud-only file is downloaded, as the synchronous read does.
      const read = await readClassed(gateway, rel, fileClass.status)
      return read.status === 'ok' ? read.bytes : nothing(read)
    }
  }

  const journalBytes = reader()
  const parsed = new Map<string, ParsedJournalFile>()
  const readJournal = async (name: string): Promise<void> => {
    const rel = join(root, name)
    const bytes = await journalBytes(rel)
    if (bytes) parsed.set(name, parseJournalBytes(bytes, join(folder, rel)))
  }
  const recordBytes = reader()
  const raws = new Map<string, unknown>()
  const readRecord = async ({ id, rel }: { id: string; rel: string }): Promise<void> => {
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
    const bytes = await recordBytes(rel)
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
  }
  // Side by side, so that a disk that answers nothing at all is waited for once.
  await Promise.all([
    mapWithConcurrency(journals, JOURNALS_AT_ONCE, readJournal),
    mapWithConcurrency(entities, RECORDS_AT_ONCE, readRecord)
  ])

  const primary: ParsedJournalFile = parsed.get(JOURNAL) ?? { status: 'absent' }
  const siblings = copies.flatMap((name): Array<[string, ParsedJournalFile]> => {
    const copy = parsed.get(name)
    return copy ? [[name, copy]] : []
  })

  const map = entityAliasMap(
    (kind) => slugs.get(kind) ?? [],
    (kind, slug) => raws.get(`${kind}/${slug}`) ?? null
  )
  for (const [k, v] of aliasMapFromJournal(journalFrom(primary, siblings))) map.set(k, v)
  return { map, complete }
}
