/**
 * Receipt Mode's entity match keys, built without blocking the main thread and ahead of the first ask.
 *
 * The keys (slug + aliases per entity) used to be built synchronously inside the first ask after any brain change:
 * every entity file read and parsed on the main thread, 190-530 ms for a brain of ~2000 entities. Now:
 *  - the build reads through the async, gateway-backed loaders, 16 files at a time, so the event loop keeps running;
 *  - one build per directory at a time (concurrent asks share it);
 *  - a build never stores its result when the directory was invalidated or changed while it ran;
 *  - `prewarmBrainMatchKeys` builds all three kinds at boot and again on an owner change, and a writer's
 *    invalidation rebuilds that directory in the background after a short quiet period, so the next ask finds it warm.
 * The matchable set is identical to the synchronous build (same loaders' decode, same sorted order).
 */
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { mapWithConcurrency } from '../infra/concurrency'
import { scheduleTimeout, type DelayScheduler } from '../infra/scheduler/timers'
import { onMemoryPartitionChange } from '../memory-partition/memory-access'
import {
  entityDirMtimeAsync,
  entityDirStampAsync,
  getMatchKeyCache,
  matchKeyEpoch,
  onMatchKeyInvalidated,
  stampsEqual,
  type MatchKeyEntry
} from './match-key-cache'
import { getSettings } from '../store'
import { brainDir, loadAccount, loadDeal, loadEntitySlugs, loadPerson, slugify } from './store'

export type EntityKind = 'person' | 'account' | 'deal'
const KINDS: readonly EntityKind[] = ['person', 'account', 'deal']
const READ_CONCURRENCY = 32

/** Quiet time after the last writer before the background rebuild starts (an ingest writes in bursts). */
export const PREWARM_QUIET_MS = 1500

/** Task MI-5: an entity matches by its own id or any alias; aliases are slugified so every key shares the id's shape. */
export function matchKeys(id: string, aliases: string[]): string[] {
  return [id, ...aliases.filter((a) => a.trim()).map((a) => slugify(a))].filter(Boolean)
}

const LOADERS: Record<EntityKind, (s: Settings, slug: string) => Promise<{ id: string; aliases: string[] } | null>> = {
  person: loadPerson,
  account: loadAccount,
  deal: loadDeal
}

const dirOf = (s: Settings, kind: EntityKind): string => join(brainDir(s), 'entities', kind)

const inflight = new Map<string, Promise<MatchKeyEntry[]>>()

async function buildEntries(s: Settings, kind: EntityKind, dir: string): Promise<MatchKeyEntry[]> {
  const cache = getMatchKeyCache()
  const cached = cache.get(dir)
  const epoch = matchKeyEpoch(dir)
  const mtimeBefore = await entityDirMtimeAsync(dir)
  // Cache present but the directory mtime drifted without our writer (external sync): a full stamp still equal
  // means the keys stand, so only the bookkeeping is refreshed.
  if (cached) {
    const stamp = await entityDirStampAsync(dir)
    if (stampsEqual(cached.stamp, stamp)) {
      cache.set(dir, { stamp, entries: cached.entries })
      return cached.entries
    }
  }
  const load = LOADERS[kind]
  const slugs = await loadEntitySlugs(s, kind)
  const read = await mapWithConcurrency(slugs, READ_CONCURRENCY, async (slug): Promise<MatchKeyEntry | null> => {
    const e = await load(s, slug)
    return e ? { slug, keys: matchKeys(e.id, e.aliases) } : null
  })
  const entries = read.filter((e): e is MatchKeyEntry => !!e)
  const after = await entityDirStampAsync(dir)
  // A writer (or an outside change) landed while the files were being read: serve this answer from what was
  // read, but never store it, so the next ask or the background rebuild reads again.
  if (matchKeyEpoch(dir) === epoch && after.mtimeMs === mtimeBefore) cache.set(dir, { stamp: after, entries })
  return entries
}

/** The match keys for one entity kind: the cached list on an unchanged brain (one directory stat), else a shared async build. */
export async function matchEntries(s: Settings, kind: EntityKind): Promise<MatchKeyEntry[]> {
  const dir = dirOf(s, kind)
  remembered.set(dir, kind)
  wire()
  const mtimeMs = getMatchKeyCache().has(dir) ? await entityDirMtimeAsync(dir) : undefined
  // Looked up after the await: a writer may have dropped the entry, and nothing may run between here and the
  // one-build-per-directory check below.
  const cached = getMatchKeyCache().get(dir)
  if (cached && cached.stamp.mtimeMs === mtimeMs) return cached.entries
  let running = inflight.get(dir)
  if (!running) {
    running = buildEntries(s, kind, dir).finally(() => {
      if (inflight.get(dir) === running) inflight.delete(dir)
    })
    inflight.set(dir, running)
  }
  return running
}

// ─── prewarm ───────────────────────────────────────────────────────────────────

/** Directories an ask or a prewarm has used: only these are rebuilt in the background after a change. */
const remembered = new Map<string, EntityKind>()
const pending = new Map<string, () => void>()
let timer: DelayScheduler = scheduleTimeout
let currentSettings: () => Settings | null = () => getSettings()
let wired = false

/** Build every kind's match keys now (boot, owner change). Never rejects. */
export async function prewarmBrainMatchKeys(s: Settings): Promise<void> {
  wire()
  await Promise.all(KINDS.map((k) => matchEntries(s, k).catch(() => undefined)))
}

function wire(): void {
  if (wired) return
  wired = true
  onMatchKeyInvalidated((dir) => {
    const kind = remembered.get(dir)
    if (!kind) return
    pending.get(dir)?.()
    pending.set(
      dir,
      timer(() => {
        pending.delete(dir)
        const s = currentSettings()
        if (s && dirOf(s, kind) === dir) void matchEntries(s, kind).catch(() => undefined)
      }, PREWARM_QUIET_MS)
    )
  })
  onMemoryPartitionChange(() => {
    const s = currentSettings()
    if (s) void prewarmBrainMatchKeys(s)
  })
}

/** Where the background rebuild reads the settings from when it runs (the app's settings; tests pass their own). */
export function configureMatchKeyPrewarm(opts: { settings: () => Settings | null; timer?: DelayScheduler }): void {
  currentSettings = opts.settings
  if (opts.timer) timer = opts.timer
  wire()
}
