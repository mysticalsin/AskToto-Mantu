import type { Settings } from '@shared/ipc'
import type { EntityKind } from '@shared/brain'
import { brainDir, brainWriteGeneration, slugify } from './store'

/**
 * D8-5: readAliasMap raw-reads every entity file plus the journal. The brain IPC handlers call it on every
 * deal outcome / commitment click, and ingest calls it per meeting. The result only changes when the brain is
 * written, so it is kept until the next write. `brainWriteGeneration` moves on every store write and purge;
 * the short time limit covers a sibling device syncing entity files in behind this process.
 * Callers get a copy: the map is a plain Map and some callers add to it.
 */
const MAX_AGE_MS = 5_000
let cached: { key: string; at: number; map: ReadonlyMap<string, unknown> } | null = null

export function cachedAliasMap<V>(s: Settings, build: () => Map<string, V>): Map<string, V> {
  const key = `${brainDir(s)}|${brainWriteGeneration()}`
  const now = Date.now()
  if (!cached || cached.key !== key || now - cached.at > MAX_AGE_MS) {
    cached = { key, at: now, map: build() }
  }
  return new Map(cached.map as ReadonlyMap<string, V>)
}

export type AliasEntry = { kind: EntityKind; id: string; displayName: string }
export type AliasMap = Map<string, AliasEntry>

interface Tombstone {
  id: string
  merged_into: string
}

function asTombstone(v: unknown): Tombstone | null {
  if (
    v &&
    typeof v === 'object' &&
    typeof (v as Record<string, unknown>).merged_into === 'string' &&
    typeof (v as Record<string, unknown>).id === 'string'
  ) {
    return v as Tombstone
  }
  return null
}

/**
 * The entity files' part of the alias map (see readEntityAliasMap), from whatever way the files were read:
 * `slugsOf` gives one kind's sorted slugs, `rawOf` one file's parsed content or null.
 */
export function entityAliasMap(
  slugsOf: (kind: EntityKind) => readonly string[],
  rawOf: (kind: EntityKind, slug: string) => unknown
): AliasMap {
  const map: AliasMap = new Map()
  const set = (alias: string, entry: AliasEntry): void => {
    const key = slugify(alias)
    if (key) map.set(key, entry)
  }
  // Follow a chain of tombstones to the current live id, cycle-guarded. Merges only ever tombstone a LIVE entity, so
  // a chain longer than one hop only arises from a later, separate merge of the same target.
  const resolveTombstone = (kind: EntityKind, id: string): string => {
    const seen = new Set<string>([id])
    let current = id
    for (;;) {
      const tomb = asTombstone(rawOf(kind, current))
      if (!tomb) return current
      if (seen.has(tomb.merged_into)) return current // cycle guard — bail at the last good id
      seen.add(tomb.merged_into)
      current = tomb.merged_into
    }
  }
  for (const kind of ['person', 'account', 'deal'] as const) {
    for (const slug of slugsOf(kind)) {
      const raw = rawOf(kind, slug)
      const tomb = asTombstone(raw)
      if (tomb) {
        const liveId = resolveTombstone(kind, slug)
        const liveRaw = rawOf(kind, liveId) as { name?: unknown } | null
        const liveName = liveRaw && typeof liveRaw.name === 'string' ? liveRaw.name : null
        if (liveName) set(tomb.id, { kind, id: liveId, displayName: liveName })
        continue
      }
      const obj = raw as { id?: unknown; name?: unknown; aliases?: unknown } | null
      if (!obj || typeof obj.name !== 'string') continue
      const id = typeof obj.id === 'string' && obj.id ? obj.id : slug
      const aliases = Array.isArray(obj.aliases) ? obj.aliases.filter((a): a is string => typeof a === 'string') : []
      set(obj.name, { kind, id, displayName: obj.name })
      for (const alias of aliases) set(alias, { kind, id, displayName: obj.name })
    }
  }
  return map
}
