/**
 * match-key-cache.ts — Receipt Mode's entity-slug match index, isolated so store.ts writers can
 * invalidate without importing context.ts (which already imports store — a cycle would soft-deadlock
 * module init and leave the cache permanently stale). This module is filesystem-only: no store import.
 *
 * Hot path on every answer ask: one directory `statSync` against the cached mtime. Writers call
 * `invalidateMatchKeyDir` so an alias edit never waits on filesystem mtime resolution.
 */
import { readdirSync, statSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

export type DirStamp = { mtimeMs: number; count: number; sizeSum: number }
export type MatchKeyEntry = { slug: string; keys: string[] }
export type MatchKeyCacheEntry = { stamp: DirStamp; entries: MatchKeyEntry[] }

const matchKeyCache = new Map<string, MatchKeyCacheEntry>()

export function getMatchKeyCache(): Map<string, MatchKeyCacheEntry> {
  return matchKeyCache
}

export function entityDirMtime(dir: string): number {
  try {
    return statSync(dir).mtimeMs
  } catch {
    return -1
  }
}

export function entityDirStamp(dir: string): DirStamp {
  try {
    const mtimeMs = statSync(dir).mtimeMs
    let count = 0
    let sizeSum = 0
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.json')) continue
      count += 1
      try {
        sizeSum += statSync(join(dir, f)).size
      } catch {
        /* file vanished mid-scan */
      }
    }
    return { mtimeMs, count, sizeSum }
  } catch {
    return { mtimeMs: -1, count: 0, sizeSum: 0 }
  }
}

export function stampsEqual(a: DirStamp, b: DirStamp): boolean {
  return a.mtimeMs === b.mtimeMs && a.count === b.count && a.sizeSum === b.sizeSum
}

export async function entityDirMtimeAsync(dir: string): Promise<number> {
  try {
    return (await stat(dir)).mtimeMs
  } catch {
    return -1
  }
}

/** Same stamp as entityDirStamp, read without blocking the main thread (the background build uses this one). */
export async function entityDirStampAsync(dir: string): Promise<DirStamp> {
  try {
    const mtimeMs = (await stat(dir)).mtimeMs
    let count = 0
    let sizeSum = 0
    const names = (await readdir(dir)).filter((f) => f.endsWith('.json'))
    for (let i = 0; i < names.length; i += 64) {
      const sizes = await Promise.all(
        names.slice(i, i + 64).map((f) =>
          stat(join(dir, f)).then(
            (st) => st.size,
            () => -1 // file vanished mid-scan
          )
        )
      )
      for (const size of sizes) {
        if (size < 0) continue
        count += 1
        sizeSum += size
      }
    }
    return { mtimeMs, count, sizeSum }
  } catch {
    return { mtimeMs: -1, count: 0, sizeSum: 0 }
  }
}

/** Bumps on every invalidation of a directory, so a build that started before one never stores its list. */
const epochs = new Map<string, number>()
export function matchKeyEpoch(dir: string): number {
  return epochs.get(dir) ?? 0
}

const invalidationListeners = new Set<(dir: string) => void>()
/** Called after a directory's cache entry was dropped (a writer landed); the brain prewarm rebuilds from it. */
export function onMatchKeyInvalidated(listener: (dir: string) => void): () => void {
  invalidationListeners.add(listener)
  return () => invalidationListeners.delete(listener)
}

/** Drop one entity-directory cache entry (pass the absolute `…/entities/{kind}` path). */
export function invalidateMatchKeyDir(dir: string): void {
  matchKeyCache.delete(dir)
  epochs.set(dir, matchKeyEpoch(dir) + 1)
  for (const l of invalidationListeners) {
    try {
      l(dir)
    } catch {
      /* a listener never blocks a writer */
    }
  }
}

/** Drop the entire match-key cache (tests / full brain purge). */
export function resetMatchKeyCacheForTests(): void {
  matchKeyCache.clear()
  for (const dir of epochs.keys()) epochs.set(dir, matchKeyEpoch(dir) + 1)
}
