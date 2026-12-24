/**
 * readAliasMap (corrections.ts) without stopping the app: the same map, read through the storage gateway.
 *
 * What each entity file says for the map is remembered per file version, so only changed files are read again.
 * A file the disk gave no answer for is not a missing file: the load fails then, because a caller that writes would
 * otherwise make a second record for a known one. A damaged or undecryptable file, or one that may not be read here, is
 * skipped, as in readAliasMap.
 */
import { basename, join } from 'node:path'
import type { EntityKind } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import { mapWithConcurrency } from '../infra/concurrency'
import { readDownloading } from '../infra/storage/background-download'
import { isClosedFile, type FileClass } from '../infra/storage/gateway'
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
  readAliasMap,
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

/** Absolute path -> the fields of that file version the map is built from. */
const remembered = new Map<string, { version: string; raw: unknown }>()
/** `until`: never while it is being built, so a slow build is not started a second time. */
let shared: { key: string; until: number; build: Promise<AliasMap> } | null = null

export async function loadAliasMap(s: Settings): Promise<AliasMap> {
  const folder = resolveMeetingsFolder(s)
  const root = brainRelDir()
  const key = `${join(folder, root)}|${brainWriteGeneration()}`
  if (!shared || shared.key !== key || Date.now() > shared.until) {
    const partitionId = currentPartitionId()
    // Pinned: an owner switch or a purge while the files were being read fails the load instead of answering.
    const build = partitionId
      ? runInPartition(partitionId, () =>
          read(folder, root).then((map) => {
            assertMemoryOpen()
            return map
          })
        )
      : read(folder, root)
    const mine = { key, until: Infinity, build }
    shared = mine
    build.then(
      () => {
        mine.until = Date.now() + MAX_AGE_MS
      },
      () => {
        if (shared === mine) shared = null
      }
    )
  }
  // A copy: the map is a plain Map and some callers add to it.
  return new Map(await shared.build)
}

/**
 * For a removal, which no other file's silence may hold back: it then goes by the records that can be read, like every
 * other step of a removal. `complete` is false, since a silent record may still name what was removed.
 */
export async function aliasMapForRemoval(s: Settings): Promise<{ map: AliasMap; complete: boolean }> {
  try {
    return { map: await loadAliasMap(s), complete: true }
  } catch (error) {
    if (!(error instanceof AliasMapUnavailableError)) throw error
    return { map: readAliasMap(s), complete: false }
  }
}

async function read(folder: string, root: string): Promise<AliasMap> {
  const gateway = storageAt(folder)
  const names = async (rel: string): Promise<string[]> => {
    const listing = await gateway.list(rel)
    if (listing.status === 'ok') return listing.names
    if (listing.status === 'missing') return []
    throw new AliasMapUnavailableError()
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

  /** A file's bytes, or null when there is no file to read. */
  const bytesOf = async (rel: string, fileClass: FileClass | undefined): Promise<Buffer | null> => {
    if (fileClass && (fileClass.status === 'missing' || isClosedFile(fileClass))) return null
    if (!fileClass || !('version' in fileClass)) throw new AliasMapUnavailableError()
    if (!fileClass.isRegular) return null
    // A cloud-only file is downloaded, as the synchronous read does.
    const result = await (fileClass.status === 'ok' ? gateway.read(rel) : readDownloading(gateway, rel))
    if (result.status === 'missing' || isClosedFile(result)) return null
    if (result.status !== 'ok') throw new AliasMapUnavailableError()
    return result.bytes
  }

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
  for (const name of journals) {
    const rel = join(root, name)
    const bytes = await bytesOf(rel, classes.get(rel))
    if (!bytes) continue
    const parsed = parseJournalBytes(bytes, join(folder, rel))
    if (name === JOURNAL) primary = parsed
    else siblings.push([name, parsed])
  }

  const map = entityAliasMap(
    (kind) => slugs.get(kind) ?? [],
    (kind, slug) => raws.get(`${kind}/${slug}`) ?? null
  )
  for (const [k, v] of aliasMapFromJournal(journalFrom(primary, siblings))) map.set(k, v)
  return map
}
