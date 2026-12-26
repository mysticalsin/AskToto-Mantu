/**
 * What History keeps of the saved meetings between calls, in memory only: nothing here is written to disk.
 * Every entry is checked against the file's (mtimeMs, ctimeMs, size) before use, so a changed file is read
 * and decrypted again.
 *
 *   - rows: each meeting's row and, within a budget, its word counts. Admitted while there is room and never
 *     evicted for another meeting: History walks the whole library in one order every time, so evicting the
 *     coldest entry would drop each one just before it was needed again.
 *   - texts: the most recently read decrypted bodies, least recently used first out.
 *
 * A confidential meeting keeps its row only. Kept apart from history-read.ts so that the code that deletes
 * meetings can drop an entry without importing the read path.
 */
import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import { isUltraLowSpec, marketedRamGB } from '@shared/device-budget'
import type { MeetingSummary } from '@shared/ipc'
import { ByteBudgetCache, READ_CACHE_MAX_BYTES } from './history-read-cache'
import { foldSearchText, type WordCounts } from './history-search-text'

export interface FileVersionKey {
  mtimeMs: number
  ctimeMs?: number
  size: number
}

export interface CachedMeeting extends FileVersionKey {
  /** Null: not a saved meeting. */
  sum: MeetingSummary | null
  /** Pre-folded title and participants for warm search scoring without repeating NFD normalization. */
  foldedTitle?: string
  foldedParticipants?: string
  words?: WordCounts
  /** Kept by the first page, which does not count words: the full list counts them. */
  uncounted?: boolean
  /** A locked row or a non-meeting: there is no body to read again. */
  empty: boolean
  /** Whether its text says it is confidential. Absent: the text could not be read, so this says nothing. */
  flagged?: boolean
  /** When this version was decoded from disk (epoch ms), for bounded reuse where ctime equals mtime. */
  cachedAt?: number
}

const WEAK = isUltraLowSpec(cpus().length, marketedRamGB(totalmem()))
const MB = 1024 * 1024
const MAX_ROWS = 5000
const rows = new ByteBudgetCache<CachedMeeting>(MAX_ROWS, (WEAK ? 32 : 64) * MB)
const texts = new ByteBudgetCache<string>(2000, WEAK ? 8 * MB : READ_CACHE_MAX_BYTES)
let session = 0
let forgets = 0

/** Where the cache stood when work started: what it read is not kept if an owner change (`session`) or a
 *  deletion (`forgets`) happened since. */
export interface CacheStamp {
  session: number
  forgets: number
}

export function cacheStamp(): CacheStamp {
  return { session, forgets }
}

export function hasCachedMeeting(path: string): boolean {
  return rows.has(path)
}

export function cachedMeeting(path: string, version: FileVersionKey): CachedMeeting | undefined {
  const hit = rows.get(path)
  return hit && hit.mtimeMs === version.mtimeMs && hit.ctimeMs === version.ctimeMs && hit.size === version.size
    ? hit
    : undefined
}

/** The body of a meeting cachedMeeting() just answered for. */
export function cachedText(path: string): string | undefined {
  return texts.get(path)
}

export function cacheMeeting(
  path: string,
  startedAt: CacheStamp,
  version: FileVersionKey,
  sum: MeetingSummary | null,
  text: string,
  words?: () => WordCounts,
  flagged?: boolean
): void {
  if (startedAt.session !== session || startedAt.forgets !== forgets) return
  const prior = cachedMeeting(path, version)
  const keep = sum !== null && text !== '' && !sum.confidential
  // Counted once per version: a body read again for its snippet keeps the counts it already has.
  const counts = keep ? (prior?.words ?? words?.()) : undefined
  texts.delete(path)
  rows.delete(path)
  // Copied: a parsed title is a slice of the decrypted file and would keep the whole file alive.
  const copiedSum = sum && (JSON.parse(JSON.stringify(sum)) as MeetingSummary)
  const row: CachedMeeting = {
    mtimeMs: version.mtimeMs,
    ctimeMs: version.ctimeMs,
    size: version.size,
    sum: copiedSum,
    ...(copiedSum
      ? {
          foldedTitle: foldSearchText(copiedSum.title),
          foldedParticipants: foldSearchText(copiedSum.participants.join(' '))
        }
      : {}),
    empty: !text,
    uncounted: keep && !counts,
    flagged: flagged ?? prior?.flagged,
    cachedAt: prior?.cachedAt ?? Date.now()
  }
  const bytes = counts?.reduce((n, [, joined]) => n + joined.length, 0) ?? 0
  if (!rows.offer(path, { ...row, words: counts }, bytes) && !rows.offer(path, row, 0)) return
  if (keep) texts.set(path, text, version.size)
}

/** An entry the listing itself found stale. Reads running for other files still keep their result. */
export function dropCachedMeeting(path: string): void {
  rows.delete(path)
  texts.delete(path)
}

/** The meeting was deleted or became confidential: a read already running must not put it back either. */
export function forgetCachedMeeting(path: string): void {
  forgets += 1
  dropCachedMeeting(path)
}

/** Drops whatever a listing no longer names: a meeting deleted elsewhere, or another meetings folder. */
export function keepOnlyCachedMeetings(folder: string, files: readonly string[]): void {
  const listed = new Set(files.map((file) => join(folder, file)))
  for (const cache of [rows, texts]) for (const path of cache.keys()) if (!listed.has(path)) cache.delete(path)
}

export function clearCachedMeetings(): void {
  session += 1
  rows.clear()
  texts.clear()
}
