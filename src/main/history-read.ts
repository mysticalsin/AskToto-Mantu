/**
 * History's list and search read path: every saved meeting's row and searchable text, read through the
 * storage gateway.
 *
 * Invariants:
 *   - No node:fs call: every listing, classify and read goes through the storage gateway, so a cloud-only,
 *     locked or kernel-blocked file costs a pool permit and a deadline, never a pinned libuv thread.
 *   - A listing classifies its files in one batch first; a file classified dataless or unknown is answered
 *     as a 'Not downloaded' row and never read, and a FIFO, socket or device is never opened. Nothing here
 *     hydrates a file: only an explicit open does (recallRead in recall.ts, meetingOpenTarget).
 *   - A newer search aborts the one still queued at the gateway (searchMeetingsLatest).
 */
import { plainSnippet } from './history-snippet'
import { getMeetingSpeechReadLimitBytes, publicMeetingTextAsync } from './features/meetings/meeting-speech'
import { join } from 'node:path'
import { resolveMeetingsFolder, decodeSavedMeetingAsync, isEncryptedBytes } from './transcripts'
import { classifyAll, storageAt } from './infra/storage/meetings-storage'
import { mapWithConcurrency } from './infra/concurrency'
import type { FileClass } from './infra/storage/gateway'
import { getSettings } from './store'
import type { MeetingSummary, RecallHit } from '@shared/ipc'
import { coachPastFromRecall, isUnreadableRecallRow } from '@shared/coach-recall'
import {
  RECALL_SEARCH_MAX_CHARS,
  RECALL_SEARCH_MAX_TERMS,
  RECALL_SEARCH_RESULT_CAP,
  type RecallSearchResult
} from '@shared/recall-search'
import { ByteBudgetCache, READ_CACHE_MAX_BYTES } from './history-read-cache'
import { measuredDurationMs } from '@shared/meeting-duration'
import { classifyMeetingMode } from '@shared/meeting-mode'
import { askSearchText, attachmentTopics, parseAskDocument } from './features/history-merge/ask-document'
import { migrateAsksIfInstalled } from './features/history-merge/install'
import { readMeetingFields as frontmatter, stripMeetingFrontmatter } from './features/meetings/meeting-document'
import { readRecapStatus } from '@shared/recap-status'

// `meeting-summary` is a first-class saved meeting under managed summary-only retention. Keep the accepted
// document kinds in one place: History, search, recap editing, and erasure must never disagree about
// whether that privacy-preserving meeting exists.
const MEETING_DOCUMENT_TYPES = new Set(['meeting-transcript', 'meeting-summary', 'ask'])

export function isMeetingDocumentType(type: string | undefined): boolean {
  return !type || MEETING_DOCUMENT_TYPES.has(type)
}

/** Ask open view. Null when this is not an ask, so a meeting transcript stays on the speech decoder. */
export function askRecallRead(text: string, fallbackTitle: string): { title: string; recap: string } | null {
  const fields = frontmatter(text)
  if (fields.type !== 'ask') return null
  const turns = parseAskDocument(text)?.turns ?? []
  const recap = turns.map((turn) => `${turn.role}: ${turn.text}`).join('\n')
  return { title: fields.title || fallbackTitle, recap }
}

/** Asks skip the speech projector. Meeting transcripts still go through it. */
export function projectSavedMeetingText(text: string): Promise<string> {
  if (frontmatter(text).type === 'ask') return Promise.resolve(text)
  return publicMeetingTextAsync(text)
}

export async function meetingFiles(folder: string, signal?: AbortSignal): Promise<string[]> {
  const listing = await storageAt(folder).list('', { signal })
  if (listing.status !== 'ok') return []
  return listing.names.filter((name) => name.endsWith('.md') && name !== 'README.md' && name !== 'index.md')
}

/** File names in the meetings folder. Does not migrate asks, read bodies, or run the speech projector.
 *  A failure to resolve the folder throws, so a chat open is refused instead of looking like an empty history. */
export async function listMeetingFileNames(): Promise<string[]> {
  return meetingFiles(resolveMeetingsFolder(getSettings()))
}

/** File names plus the classified mode. Does not migrate asks and does not run the speech projector.
 *  One unreadable file contributes an empty mode. A failure to resolve the folder throws. */
export async function listMeetingFolderFiles(): Promise<{ file: string; mode: string }[]> {
  const folder = resolveMeetingsFolder(getSettings())
  const names = await meetingFiles(folder)
  if (names.length === 0) return []
  const gateway = storageAt(folder)
  const classes = await classifyAll(gateway, names)
  const rows = await mapWithConcurrency(names, 16, async (file) => ({
    file,
    mode: await readStoredMode(folder, file, classes.get(file))
  }))
  return rows.map((row, i) => row ?? { file: names[i] as string, mode: '' })
}

function classifyStoredModeText(text: string): string {
  const fields = frontmatter(text)
  const classified = classifyMeetingMode({
    mode: fields.mode,
    title: fields.title,
    label: fields.call_type
  })
  if (classified.source === 'none') return ''
  return classified.mode.length <= 64 ? classified.mode : ''
}

async function readStoredMode(folder: string, file: string, fileClass?: FileClass): Promise<string> {
  try {
    // Never hydrate cloud-only OneDrive/iCloud placeholders or open non-regular files (FIFO/socket).
    if (fileClass && (fileClass.status !== 'ok' || ('isRegular' in fileClass && !fileClass.isRegular))) return ''
    const path = join(folder, file)
    if (fileClass && 'version' in fileClass) {
      const hit = cachedRead(path)
      // Ask documents cache stripped search text without frontmatter; only reuse cached text with intact frontmatter.
      if (
        hit &&
        hit.mtimeMs === fileClass.version.mtimeMs &&
        hit.size === fileClass.version.size &&
        hit.read?.text.startsWith('---')
      ) {
        return classifyStoredModeText(hit.read.text)
      }
    }
    const raw = await storageAt(folder).read(file)
    if (raw.status !== 'ok') return ''
    const decoded = await decodeSavedMeetingAsync(raw.bytes, false, path)
    if (!decoded.ok || !decoded.text) return ''
    return classifyStoredModeText(decoded.text)
  } catch {
    return ''
  }
}

/** A History row. `notDownloaded` marks a file whose bytes are not on this device (a cloud-only
 *  placeholder): listed from its name, never read; opening it hydrates it explicitly (openExplicitly in
 *  recall.ts), and History shows it with MeetingSummary.notDownloaded. */
export type HistoryRow = MeetingSummary

interface Read {
  sum: HistoryRow
  text: string
  /** Lazily populated and cached alongside `text` so Recall search avoids repeated frontmatter stripping and lowercasing. */
  searchBody?: string
  searchBodyLower?: string
  searchTitleLower?: string
}

/** Allocation-free substring occurrence count (avoids creating temporary arrays via `split(term)`). */
function countOccurrences(haystack: string, needle: string): number {
  let count = 0
  let pos = 0
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count += 1
    pos += needle.length
  }
  return count
}

/** A MeetingSummary stub for a REAL encrypted meeting that failed to decrypt on this device (foreign
 *  keychain — see transcripts.ts's UNDECRYPTABLE_MSG), kept in list/search results instead of dropped,
 *  with `locked: true` as the affordance signal. NOTE: `locked` is not yet declared on the shared
 *  MeetingSummary type (src/shared/ipc.ts, outside this file's scope) — it still flows through at
 *  runtime (see lockedStub/readMeetingUncached below) since it's a real own property on the object, not
 *  a type-only annotation. A renderer that wants to show a lock icon needs a `'locked' in m` runtime
 *  check today, or `locked?: boolean` added to MeetingSummary itself as a follow-up. */
interface LockedMeetingSummary extends MeetingSummary {
  locked: true
}

// Métis's own filenames are always `YYYY-MM-DD_HHMMSS-<slug>.md` (see stamp()/slug() in transcripts.ts).
// These two patterns are the only signal left to tell a real meeting from a non-meeting file once
// decryption has failed — its `type:` frontmatter can't be read — so lockedStub() below uses them to
// keep genuinely non-meeting files dropped, same as the decryptable path already does via fm.type.
export const DRAFT_FILENAME = /^\.autosave-draft-/ // saveDraftTranscript's in-progress autosave — never a real meeting
const NOTE_FILENAME = /^\d{4}-\d{2}-\d{2}_\d{6}-note-/ // saveNote always inserts this literal segment
// Deliberately a separate copy of sweepExpiredMeetings' own FILENAME_TIMESTAMP regex in recall.ts, rather
// than one shared const: this module owns the read path, recall.ts the retention sweep.
const STUB_FILENAME_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})-/

/** Best-effort display stub for a real meeting file we can't render right now, so it stays visible
 *  (instead of silently vanishing) with a lock affordance. Returns null for the one case a filename
 *  alone can still rule out as NOT a meeting: a draft autosave or a quick note (see DRAFT_FILENAME/
 *  NOTE_FILENAME). `label` names the reason in the title — undecryptable on this device ("Locked", the
 *  default) vs. temporarily unreadable ("Unavailable", see UNREADABLE); both need the same visible row. */
function lockedStub(file: string, label = 'Locked'): LockedMeetingSummary | null {
  if (DRAFT_FILENAME.test(file) || NOTE_FILENAME.test(file)) return null
  const m = file.match(STUB_FILENAME_TIMESTAMP)
  const date = m ? new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`) : null
  const slugPart = file.replace(/\.md$/, '').replace(STUB_FILENAME_TIMESTAMP, '').replace(/-/g, ' ').trim()
  return {
    file,
    title: `${label} — ${slugPart || file}`,
    date: date && !isNaN(date.getTime()) ? date.toISOString() : '',
    mode: 'general',
    durationMin: 0,
    participants: [],
    locked: true
  }
}

// Per-file read cache validated by (mtimeMs, size) on every use. List and search previously re-read
// AND re-decrypted every meeting file on every call — per keystroke while searching — the one path
// that degrades linearly as the library grows, with decryption work on the main process. A stat()
// replaces the full read+decode when the file is unchanged; any mtime/size change re-reads, and a
// vanished file drops its entry. Saved meetings are immutable-after-write, so hits are the norm.
// Null results (non-meeting or undecryptable files) are cached too, so they stop costing reads. A file
// whose bytes are not on this device is answered with a fresh 'Not downloaded' row and never cached here:
// hydration changes neither mtimeMs nor size, so a cached stub would outlive the download. A keystroke
// still never re-reads such a file: the gateway remembers a dataless, unknown or timed-out read for
// FAILURE_TTL_MS, and forgets it when an explicit open hydrates the file. Any other failed read (a
// share-lock, a transient error) is deliberately never cached (see UNREADABLE below).
interface CacheEntry {
  mtimeMs: number
  ctimeMs?: number
  size: number
  read: Read | null
}
// Least-recently-used and byte-bounded (history-read-cache.ts), so a pathological folder cannot grow it
// without limit, a large library cannot keep its decrypted text resident, and a full cache drops the cold
// entries instead of every warm one. An entry is accounted at its file size when it holds text.
const READ_CACHE_MAX = 2000
const readCache = new ByteBudgetCache<CacheEntry>(READ_CACHE_MAX, READ_CACHE_MAX_BYTES)
const newestFirstDateCollator = new Intl.Collator()
const SEARCH_BURST_TTL_MS = 250
let searchBurstCache: { folder: string; at: number; reads: Array<Read | null> } | null = null
let listInFlight: Promise<HistoryRow[]> | null = null

export function compareMeetingRowsNewestFirst(a: Pick<HistoryRow, 'date'>, b: Pick<HistoryRow, 'date'>): number {
  return newestFirstDateCollator.compare(b.date || '', a.date || '')
}

/** An account switch or a sign-out ends the session the decrypted text was cached for (G19). */
export function clearHistoryReadCache(): void {
  readCache.clear()
  searchBurstCache = null
}

function cachedRead(path: string): CacheEntry | undefined {
  return readCache.get(path)
}

function cacheRead(path: string, entry: CacheEntry): void {
  readCache.set(path, entry, entry.read?.text ? entry.size : 0)
}

/** Sentinel for "this file could not be READ at all" — an unhydrated OneDrive Files-On-Demand
 *  placeholder while offline, or an AV/EDR share-lock (the same transient conditions writeSaved
 *  already retries around, see transcripts.ts). Kept distinct from `null` ("not a meeting file"),
 *  which is a permanent verdict and safe to cache. A thrown read is neither: stat() still succeeds on
 *  a placeholder, and hydration changes neither mtimeMs nor size, so caching that failure would key it
 *  to a value nothing invalidates and the meeting would stay invisible until the app restarts. */
export const UNREADABLE = Symbol('unreadable')

/** The row for a file whose bytes are not on this device: listed, never read. */
function notDownloadedRow(file: string): Read | null {
  const stub = lockedStub(file, 'Not downloaded')
  return stub ? { text: '', sum: { ...stub, notDownloaded: true } } : null
}

/** The row for a file that could not be read right now: listed, retried on the next listing. */
function unavailableRow(file: string): Read | null {
  const stub = lockedStub(file, 'Unavailable')
  return stub ? { text: '', sum: { ...stub, unavailable: true } } : null
}

/** The row for a file whose bytes read fine but cannot be projected: the same bytes fail every time, so the
 *  verdict is cached against (mtimeMs, size) like any other, and the row says so instead of "try again". */
function unprojectableRow(file: string): Read | null {
  const stub = lockedStub(file, 'Could not read this meeting file')
  return stub ? { text: '', sum: { ...stub, unavailable: true } } : null
}

/** A thrown projection error is permanent for these bytes only when the deterministic projector itself refuses
 *  them (UNPROJECTABLE). A worker refusal, crash or resource limit is transient: not cached, retried next listing. */
export function isTransientProjectionError(error: unknown): boolean {
  return !(error instanceof Error && error.name === 'UNPROJECTABLE')
}

/** Read + decode one file (async), parse its frontmatter. Null if it isn't a saved meeting.
 *  `fileClass` comes from the listing's one batched classify, so a file classified dataless or unknown is
 *  answered as a 'Not downloaded' row without ever being read. Served from readCache when the file is
 *  unchanged since the last read. */
async function readMeeting(
  folder: string,
  file: string,
  fileClass: FileClass | undefined,
  signal?: AbortSignal
): Promise<Read | null> {
  const path = join(folder, file)
  if (!fileClass || fileClass.status === 'missing') {
    readCache.delete(path)
    return null
  }
  if (!('version' in fileClass)) {
    readCache.delete(path)
    return unavailableRow(file)
  }
  if (!fileClass.isRegular) {
    // A FIFO, socket or device is never opened by a listing or a search: it would pin a pool thread.
    readCache.delete(path)
    return unavailableRow(file)
  }
  const { mtimeMs, ctimeMs, size } = fileClass.version
  const notLocal = (): Read | null => {
    readCache.delete(path)
    return notDownloadedRow(file)
  }
  if (fileClass.status !== 'ok') return notLocal()
  const hit = cachedRead(path)
  if (hit && hit.mtimeMs === mtimeMs && hit.ctimeMs === ctimeMs && hit.size === size) return hit.read
  const read = await readMeetingUncached(folder, file, signal)
  if (read === NOT_LOCAL) return notLocal()
  if (read === UNREADABLE) {
    // Drop any stale entry and cache nothing, so the next list/search retries the read instead of
    // serving a transient failure the user has no way to invalidate. The meeting keeps its row as a
    // stub rather than disappearing from History and search with no signal at all.
    readCache.delete(path)
    return unavailableRow(file)
  }
  const verdict = read === UNPROJECTABLE ? unprojectableRow(file) : read
  cacheRead(path, { mtimeMs, ctimeMs, size, read: verdict })
  return verdict
}

/** Reads one listing's files: a single batched classify, then a read of each file classified local. Aborting
 *  `signal` ends the queued classify and every queued read at the gateway, and the listing comes back empty. */
export async function readMeetings(
  folder: string,
  files: readonly string[],
  signal?: AbortSignal
): Promise<Array<Read | null>> {
  const gateway = storageAt(folder)
  const classes = await classifyAll({ ...gateway, classify: (paths) => gateway.classify(paths, { signal }) }, files)
  if (signal?.aborted) return []
  const read = await mapWithConcurrency(files, 16, (f) => readMeeting(folder, f, classes.get(f), signal))
  // Reads cut short by a superseding search answer 'Unavailable'; those rows are not a listing.
  return signal?.aborted ? [] : read.map((r) => r ?? null)
}

/** The gateway says this file's bytes are not on this device (or would not arrive in time). */
const NOT_LOCAL = Symbol('not-local')
/** The file read fine but its speech-provenance projection threw: permanent for these bytes. */
const UNPROJECTABLE = Symbol('unprojectable')

async function readMeetingUncached(
  folder: string,
  file: string,
  signal?: AbortSignal
): Promise<Read | null | typeof UNREADABLE | typeof NOT_LOCAL | typeof UNPROJECTABLE> {
  const maxBytes = getMeetingSpeechReadLimitBytes()
  const raw = await storageAt(folder).read(file, { signal, ...(maxBytes ? { maxBytes } : {}) })
  if (raw.status !== 'ok') {
    if (raw.status === 'dataless' || raw.status === 'unknown' || raw.status === 'timeout') return NOT_LOCAL
    // A THROWN read means "can't read it right now", which is not the same verdict as "not a meeting
    // file" — the caller must not cache it, and must not drop the meeting. Split out from the catch
    // below so only the read itself can produce it: decodeSaved never throws (see transcripts.ts).
    return UNREADABLE
  }
  try {
    const decoded = await decodeSavedMeetingAsync(raw.bytes, false, join(folder, file))
    if (!decoded.ok) {
      if (!isEncryptedBytes(raw.bytes)) return null
      const stub = lockedStub(file)
      return stub ? { text: '', sum: stub } : null
    }
    let text: string
    // An ask is a saved chat, not a meeting transcript. A pasted speech-frame marker must not make
    // History refuse the file. Meeting transcripts still go through the projector.
    if (frontmatter(decoded.text).type === 'ask') {
      text = decoded.text
    } else {
      try {
        text = await publicMeetingTextAsync(decoded.text)
      } catch (error) {
        return isTransientProjectionError(error) ? UNREADABLE : UNPROJECTABLE
      }
    }
    if (!text) {
      // decodeSaved returns '' both for "not a meeting file" and for a REAL meeting encrypted at rest
      // that this device's keychain can't decrypt (a different machine/user — see transcripts.ts's
      // UNDECRYPTABLE_MSG). Only the latter should still show up, as a locked stub, so it never just
      // vanishes; a file that isn't one of Métis's encrypted saves at all stays dropped.
      if (!isEncryptedBytes(raw.bytes)) return null
      const stub = lockedStub(file)
      return stub ? { text: '', sum: stub } : null
    }
    const fm = frontmatter(text)
    if (!isMeetingDocumentType(fm.type)) return null
    const topics =
      fm.type === 'ask'
        ? attachmentTopics(text)
        : (fm.topics || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
    return {
      text: fm.type === 'ask' ? askSearchText(text) : text,
      sum: {
        file,
        title: fm.title || file.replace(/\.md$/, ''),
        date: fm.date || '',
        mode: classifyMeetingMode({ mode: fm.mode, title: fm.title, label: fm.call_type }).mode,
        durationMin: Number(fm.duration_min || 0),
        ...(measuredDurationMs(fm.duration_ms === undefined ? undefined : Number(fm.duration_ms)) !== undefined
          ? { durationMs: measuredDurationMs(Number(fm.duration_ms)) }
          : {}),
        participants: (fm.participants || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        ...(topics.length ? { topics } : {}),
        ...(fm.status === 'recovered' ? { recovered: true } : {}),
        ...(fm.confidential === 'true' ? { confidential: true } : {}),
        ...(readRecapStatus(fm.recap_status) ? { recapStatus: readRecapStatus(fm.recap_status) } : {})
      }
    }
  } catch {
    // Transient decode/allocation/truncation throw: never poison readCache with null so next listing retries.
    return UNREADABLE
  }
}

/** Newest-first list of saved meetings. Coalesces concurrent calls single-flight while staying strictly fresh on disk. */
export async function listMeetings(): Promise<HistoryRow[]> {
  if (listInFlight) return listInFlight
  const run = (async () => {
    await migrateAsksIfInstalled().catch(() => undefined)
    const folder = resolveMeetingsFolder(getSettings())
    const reads = await readMeetings(folder, await meetingFiles(folder))
    searchBurstCache = { folder, at: Date.now(), reads }
    return reads
      .filter((r): r is Read => r !== null)
      .map((r) => r.sum)
      .sort(compareMeetingRowsNewestFirst)
  })().finally(() => {
    if (listInFlight === run) listInFlight = null
  })
  listInFlight = run
  return run
}

/** The search terms: the query cut at the character cap, lowercased, one-character words dropped, at most the
 *  term cap. Bounding them bounds the scoring work a pasted wall of text could cost the main process. */
export function parseSearchTerms(query: string): string[] {
  return query
    .slice(0, RECALL_SEARCH_MAX_CHARS)
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 1)
    .slice(0, RECALL_SEARCH_MAX_TERMS)
}

async function readMeetingsForSearch(
  folder: string,
  signal?: AbortSignal,
  allowBurst = false
): Promise<Array<Read | null>> {
  if (
    allowBurst &&
    searchBurstCache &&
    searchBurstCache.folder === folder &&
    Date.now() - searchBurstCache.at <= SEARCH_BURST_TTL_MS
  ) {
    return searchBurstCache.reads
  }
  const files = await meetingFiles(folder, signal)
  if (signal?.aborted) return []
  const reads = await readMeetings(folder, files, signal)
  if (!signal?.aborted) searchBurstCache = { folder, at: Date.now(), reads }
  return reads
}

/** Keyword search across saved meetings; returns the best scored hits with a snippet, and how many matched. */
export async function searchMeetings(
  query: string,
  signal?: AbortSignal,
  allowBurst = false
): Promise<RecallSearchResult> {
  await migrateAsksIfInstalled().catch(() => undefined)
  const folder = resolveMeetingsFolder(getSettings())
  const terms = parseSearchTerms(query)
  if (!terms.length) return { hits: [], total: 0 }
  const read = await readMeetingsForSearch(folder, signal, allowBurst)
  const hits: RecallHit[] = []
  for (const r of read) {
    if (!r) continue
    const { sum, text } = r
    // A locked, not-downloaded, or unavailable row has an empty body and a status title
    // ("Locked — acme"). The title bonus would publish that label as if it were recall text.
    if (isUnreadableRecallRow(sum)) continue
    // Strip the frontmatter block before scoring/snippeting so boilerplate keys (type, source,
    // status, etc.) don't manufacture hits or snippets for terms that never appear in the actual
    // recap/transcript body (mirrors the delimiter the frontmatter() helper already uses).
    // Memoized on the cached Read object so repeated keystrokes skip stripping and lowercasing.
    const body = (r.searchBody ??= stripMeetingFrontmatter(text))
    const lc = (r.searchBodyLower ??= body.toLowerCase())
    const titleLc = (r.searchTitleLower ??= sum.title.toLowerCase())
    let score = 0
    for (const t of terms) {
      const inTitle = titleLc.includes(t) ? 3 : 0
      const count = countOccurrences(lc, t)
      score += inTitle + count
    }
    if (score === 0) continue
    // Anchor the snippet on a term that actually occurs in the body, falling back to terms[0] only
    // if none do (a multi-word search whose first word only matched via the title bonus).
    const anchor = terms.find((t) => lc.includes(t)) ?? terms[0]
    const first = lc.indexOf(anchor)
    const start = Math.max(0, first - 60)
    const snippet = plainSnippet(body.slice(start, start + 200))
    const hit = { ...sum, snippet, score }
    // A title-only hit whose label is a stub is not a prior, even if the row was not flagged.
    if (!snippet && coachPastFromRecall({ hits: [hit] }) === null) continue
    hits.push(hit)
  }
  return { hits: hits.sort((a, b) => b.score - a.score).slice(0, RECALL_SEARCH_RESULT_CAP), total: hits.length }
}

let activeSearch: AbortController | null = null

/** The IPC search: a newer keystroke aborts the search still queued at the storage gateway, whose caller
 *  gets no hits. */
export function searchMeetingsLatest(query: string): Promise<RecallSearchResult> {
  activeSearch?.abort()
  const search = (activeSearch = new AbortController())
  return searchMeetings(query, search.signal, true).finally(() => {
    if (activeSearch === search) activeSearch = null
  })
}
