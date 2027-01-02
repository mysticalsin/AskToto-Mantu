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
 *   - A newer search stops the one still running (searchMeetingsLatest).
 *   - History's first page reads only the newest files by name (listNewestMeetings); the full list decides
 *     about every file whose name does not tell its date.
 *   - Work is cut into short slices (breathe), so a large library never holds the main thread.
 */
import { getMeetingSpeechReadLimitBytes, publicMeetingTextAsync } from './features/meetings/meeting-speech'
import { dirname, join } from 'node:path'
import { isOpenAccountName } from './memory-partition/item-owner'
import { resolveMemoryAccess } from './memory-partition/memory-access'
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
import {
  cacheMeeting,
  cacheStamp,
  cachedMeeting,
  cachedText,
  clearCachedMeetings,
  dropCachedMeeting,
  keepOnlyCachedMeetings
} from './history-cache'
import { breathe, countTerm, countWords, foldSearchText, snippetOf, type WordCounts } from './history-search-text'
import { measuredDurationMs } from '@shared/meeting-duration'
import { classifyMeetingMode } from '@shared/meeting-mode'
import { HISTORY_FIRST_PAGE } from '@shared/history-trace'
import { askSearchText, attachmentTopics, parseAskDocument } from './features/history-merge/ask-document'
import { migrateAsksIfInstalled } from './features/history-merge/install'
import {
  hasMeetingFlag,
  readMeetingFields as frontmatter,
  stripMeetingFrontmatter
} from './features/meetings/meeting-document'
import { readRecapStatus } from '@shared/recap-status'

// `meeting-summary` is a first-class saved meeting under managed summary-only retention. Keep the accepted
// document kinds in one place: History, search, recap editing, and erasure must never disagree about
// whether that privacy-preserving meeting exists.
const MEETING_DOCUMENT_TYPES = new Set(['meeting-transcript', 'meeting-summary', 'ask'])

export function isMeetingDocumentType(type: string | undefined): boolean {
  return !type || MEETING_DOCUMENT_TYPES.has(type)
}

/** Ask open view. Null when this is not an ask, so a meeting transcript stays on the speech decoder. */
export function askRecallRead(
  text: string,
  fallbackTitle: string
): { title: string; recap: string; chat: Array<{ role: 'user' | 'assistant'; text: string }> } | null {
  const fields = frontmatter(text)
  if (fields.type !== 'ask') return null
  const turns = parseAskDocument(text)?.turns ?? []
  const recap = turns.map((turn) => `${turn.role}: ${turn.text}`).join('\n')
  const chat = turns.map(({ role, text }) => ({ role, text }))
  return { title: fields.title || fallbackTitle, recap, chat }
}

/** Asks skip the speech projector. Meeting transcripts still go through it. */
export function projectSavedMeetingText(text: string): Promise<string> {
  if (frontmatter(text).type === 'ask') return Promise.resolve(text)
  return publicMeetingTextAsync(text)
}

const FOLDER_UNANSWERED = 'The meetings folder did not answer.'

/** A missing folder is gone (a fresh install, or removed by hand) when the one above it answers. When that one is
 *  out of reach too, the whole drive or share is away. A Mac volume that is itself the folder is away when missing:
 *  /Volumes answers without it. */
const isGone = async (folder: string): Promise<boolean> =>
  !(process.platform === 'darwin' && dirname(folder) === '/Volumes') &&
  (await storageAt(dirname(folder)).list('')).status === 'ok'

/** The saved meetings' file names. Throws when the folder did not answer, so no caller takes that for an empty
 *  library. A folder that is gone holds none, and a stopped (aborted) listing answers none. */
export async function meetingFiles(folder: string, signal?: AbortSignal): Promise<string[]> {
  const listing = await storageAt(folder).list('', { signal })
  if (listing.status !== 'ok') {
    if (signal?.aborted || (listing.status === 'missing' && (await isGone(folder)))) return []
    // No path or name in the message: it crosses to the renderer and into logs.
    throw new Error(FOLDER_UNANSWERED)
  }
  // The one place saved meetings are listed: History, search, recap backlog, export, retention and erase start here.
  await resolveMemoryAccess()
  return listing.names.filter(
    (name) => name.endsWith('.md') && name !== 'README.md' && name !== 'index.md' && isOpenAccountName(name)
  )
}

export const currentMeetingsFolder = (): string => resolveMeetingsFolder(getSettings())

/** File names in the meetings folder. Does not migrate asks, read bodies, or run the speech projector.
 *  A failure to resolve the folder throws, so a chat open is refused instead of looking like an empty history.
 *  Null when the folder did not answer: saved chats ask, they live outside it, and refusing them all would lose the
 *  turns just spoken. */
export async function listMeetingFileNames(): Promise<string[] | null> {
  return meetingFiles(currentMeetingsFolder()).catch((error: unknown) => {
    if (error instanceof Error && error.message === FOLDER_UNANSWERED) return null
    throw error
  })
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
      const text = cachedMeeting(path, fileClass.version) ? cachedText(path) : undefined
      // Ask documents cache stripped search text without frontmatter; only reuse cached text with intact frontmatter.
      if (text?.startsWith('---')) return classifyStoredModeText(text)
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
  /** Pre-folded title and participants when served from the cache. */
  foldedTitle?: string
  foldedParticipants?: string
  /** Absent when the answer came from the cache and the caller did not ask for the body. */
  text?: string
  words?: WordCounts
  /** See CachedMeeting.flagged. */
  flagged?: boolean
}

/** How much of a meeting a caller needs: what is not cached of it is read from disk again. 'page' is a row
 *  whose words are left for the full list to count. */
type Need = 'page' | 'row' | 'words' | 'text'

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

// What is kept between calls lives in history-cache.ts, checked against (mtimeMs, ctimeMs, size) on every use.
// Null results (non-meeting files) are kept too, so they stop costing reads. A file whose bytes are not on this
// device is answered with a fresh 'Not downloaded' row and never cached: hydration changes neither mtimeMs nor
// size, so a cached stub would outlive the download. A keystroke still never re-reads such a file: the gateway
// remembers a dataless, unknown or timed-out read for FAILURE_TTL_MS, and forgets it when an explicit open
// hydrates the file. Any other failed read (a share-lock, a transient error) is never cached (see UNREADABLE).
const newestFirstDateCollator = new Intl.Collator()
let listInFlight: Promise<HistoryRow[]> | null = null
/** The one run that starts when listInFlight ends, shared by everyone who asked meanwhile. */
let listQueued: Promise<HistoryRow[]> | null = null
let activeSearch: AbortController | null = null

export function compareMeetingRowsNewestFirst(a: Pick<HistoryRow, 'date'>, b: Pick<HistoryRow, 'date'>): number {
  return newestFirstDateCollator.compare(b.date || '', a.date || '')
}

/** An account switch or a sign-out ends the session the decrypted text was cached for (G19). */
export function clearHistoryReadCache(): void {
  clearCachedMeetings()
  activeSearch?.abort()
  listInFlight = null
  listQueued = null
}

/** What History scores: the body without the frontmatter, so keys such as `type` or `source` cannot
 *  manufacture a hit. */
function wordsOf(read: Read): WordCounts {
  return (read.words ??= countWords(foldSearchText(stripMeetingFrontmatter(read.text ?? ''))))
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
 *  answered as a 'Not downloaded' row without ever being read. Served from the cache when the file is
 *  unchanged since the last read and the cache still holds what `need` asks for. */
async function readMeeting(
  folder: string,
  file: string,
  fileClass: FileClass | undefined,
  need: Need,
  session: number,
  signal?: AbortSignal
): Promise<Read | null> {
  const path = join(folder, file)
  if (!fileClass || fileClass.status === 'missing') {
    dropCachedMeeting(path)
    return null
  }
  if (!('version' in fileClass)) {
    dropCachedMeeting(path)
    return unavailableRow(file)
  }
  if (!fileClass.isRegular) {
    // A FIFO, socket or device is never opened by a listing or a search: it would pin a pool thread.
    dropCachedMeeting(path)
    return unavailableRow(file)
  }
  const notLocal = (): Read | null => {
    dropCachedMeeting(path)
    return notDownloadedRow(file)
  }
  if (fileClass.status !== 'ok') return notLocal()
  const hit = cachedMeeting(path, fileClass.version)
  if (hit) {
    if (!hit.sum) return null
    const { sum } = hit
    const text = hit.empty ? '' : cachedText(path)
    if (need !== 'page' && hit.uncounted && text) {
      const count = (): WordCounts => wordsOf({ sum, text })
      cacheMeeting(path, { ...cacheStamp(), session }, fileClass.version, sum, text, count)
    }
    if (need === 'page' || need === 'row' || text !== undefined || (need === 'words' && hit.words)) {
      const current = cachedMeeting(path, fileClass.version)
      return {
        sum,
        foldedTitle: current?.foldedTitle ?? hit.foldedTitle,
        foldedParticipants: current?.foldedParticipants ?? hit.foldedParticipants,
        text,
        words: current?.words
      }
    }
  }
  // The session of the whole listing: files it reads after a sign-out belong to the owner who asked for it.
  const startedAt = { ...cacheStamp(), session }
  const read = await readMeetingUncached(folder, file, signal)
  if (read === NOT_LOCAL) return notLocal()
  if (read === UNREADABLE) {
    // Drop any stale entry and cache nothing, so the next list/search retries the read instead of
    // serving a transient failure the user has no way to invalidate. The meeting keeps its row as a
    // stub rather than disappearing from History and search with no signal at all. A read cut short by a
    // newer search is not a failure of the file, so it drops nothing.
    if (!signal?.aborted) dropCachedMeeting(path)
    return unavailableRow(file)
  }
  const verdict = read === UNPROJECTABLE ? unprojectableRow(file) : read
  await breathe()
  const words = need === 'page' ? undefined : (): WordCounts => wordsOf(verdict as Read)
  cacheMeeting(path, startedAt, fileClass.version, verdict?.sum ?? null, verdict?.text ?? '', words, verdict?.flagged)
  return verdict
}

/** One listing's files, newest first (so the newest are the ones the cache has room for): a single batched
 *  classify, then `visit` over each meeting. Results keep the order of `files`. Aborting `signal` ends the
 *  queued classify and every queued read at the gateway, and the listing comes back empty. */
async function mapMeetings<T>(
  folder: string,
  files: readonly string[],
  need: Need,
  visit: (read: Read | null, index: number) => T,
  signal?: AbortSignal
): Promise<T[]> {
  const gateway = storageAt(folder)
  const { session } = cacheStamp()
  const newestFirst = files.map((_, i) => i).sort((a, b) => ((files[a] as string) < (files[b] as string) ? 1 : -1))
  const classes = await classifyAll(
    { ...gateway, classify: (paths) => gateway.classify(paths, { signal }) },
    newestFirst.map((i) => files[i] as string)
  )
  if (signal?.aborted) return []
  const out = new Array<T>(files.length)
  await mapWithConcurrency(
    newestFirst,
    16,
    async (i) => {
      await breathe()
      const file = files[i] as string
      const read = await readMeeting(folder, file, classes.get(file), need, session, signal)
      await breathe()
      out[i] = visit(read, i)
    },
    () => signal?.aborted === true
  )
  // Reads cut short by a superseding search answer 'Unavailable'; those rows are not a listing.
  return signal?.aborted ? [] : out
}

/** Every file's row and body, for the callers that check the text itself. */
export function readMeetings(
  folder: string,
  files: readonly string[],
  signal?: AbortSignal
): Promise<Array<{ sum: HistoryRow; text: string } | null>> {
  return mapMeetings(folder, files, 'text', (read) => read && { sum: read.sum, text: read.text ?? '' }, signal)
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
    // A copy without a turn, made by an earlier version, is not listed or searched. The file stays.
    if (fm.type === 'ask' && parseAskDocument(text)?.turns.length === 0) return null
    const topics =
      fm.type === 'ask'
        ? attachmentTopics(text)
        : (fm.topics || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
    return {
      text: fm.type === 'ask' ? askSearchText(text) : text,
      flagged: hasMeetingFlag(decoded.text, 'confidential'),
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

/** Newest-first list of saved meetings. One run at a time. A run reads the names once, at its start, so a call
 *  that arrives while one is going gets the run after it, not its older answer. */
export function listMeetings(): Promise<HistoryRow[]> {
  if (listQueued) return listQueued
  if (!listInFlight) return startListRun()
  const { session } = cacheStamp()
  const next = (): Promise<HistoryRow[]> => {
    // A sign-out dropped this run: it must not read the next owner's meetings for the one who asked.
    if (cacheStamp().session !== session) throw new Error('The session that asked for this list has ended.')
    listQueued = null
    return startListRun()
  }
  return (listQueued = listInFlight.then(next, next))
}

function startListRun(): Promise<HistoryRow[]> {
  const run = (async () => {
    await migrateAsksIfInstalled().catch(() => undefined)
    const folder = resolveMeetingsFolder(getSettings())
    const files = await meetingFiles(folder)
    keepOnlyCachedMeetings(folder, files)
    const rows = await mapMeetings(folder, files, 'row', (read) => read?.sum ?? null)
    return rows.filter((row): row is HistoryRow => row !== null).sort(compareMeetingRowsNewestFirst)
  })().finally(() => {
    if (listInFlight === run) listInFlight = null
  })
  return (listInFlight = run)
}

/** Whether a row's own date is the one its file name tells, give or take the zones it may be written in. */
function datedAsNamed({ file, date }: HistoryRow): boolean {
  const m = file.match(STUB_FILENAME_TIMESTAMP)
  if (!m) return false
  const named = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`)
  return Math.abs(Date.parse(date) - named.getTime()) <= NAME_DATE_SLACK_MS
}
const NAME_DATE_SLACK_MS = 36 * 60 * 60 * 1000

/** The least a further batch of the first page reads: each batch can cost one cloud-file check. */
const PAGE_BATCH_MIN = 16

/**
 * The rows History shows before the full list: the newest `count` meetings whose file names tell their date.
 * It stops reading once they are found. An ask, a renamed file, a row dated otherwise than its name and a
 * meeting named like a quick note are left to the full list, which places them. No word counts, no ask
 * migration, no cache pruning.
 */
export async function listNewestMeetings(count: number): Promise<HistoryRow[]> {
  const wanted = Math.min(Math.max(0, Math.trunc(count) || 0), HISTORY_FIRST_PAGE)
  const { session } = cacheStamp()
  const folder = resolveMeetingsFolder(getSettings())
  const names = await meetingFiles(folder)
  const newest = names
    .filter((name) => STUB_FILENAME_TIMESTAMP.test(name) && !NOTE_FILENAME.test(name))
    .sort()
    .reverse()
  const found = new Map<string, HistoryRow>()
  // Growing batches, so a run of files that are no meetings costs a few cloud-file checks and not one each.
  let least = 0
  for (let at = 0; found.size < wanted && at < newest.length; least = Math.max(PAGE_BATCH_MIN, least * 2)) {
    const batch = newest.slice(at, at + Math.max(least, wanted - found.size))
    at += batch.length
    await mapMeetings(folder, batch, 'page', (read) => {
      if (read && datedAsNamed(read.sum)) found.set(read.sum.file, read.sum)
    })
    // A sign-out between two batches: the names were listed for the owner who asked.
    if (cacheStamp().session !== session) return []
  }
  // Listing order before the sort, so equal dates land as they do in the full list.
  return names
    .flatMap((name) => found.get(name) ?? [])
    .sort(compareMeetingRowsNewestFirst)
    .slice(0, wanted)
}

/** The search terms: the query cut at the character cap, folded like the text it is matched against,
 *  one-character words dropped, at most the term cap. Bounding them bounds the scoring work a pasted wall of
 *  text could cost the main process. */
export function parseSearchTerms(query: string): string[] {
  return foldSearchText(query.normalize('NFC').slice(0, RECALL_SEARCH_MAX_CHARS))
    .split(/\s+/)
    .filter((t) => t.length > 1)
    .slice(0, RECALL_SEARCH_MAX_TERMS)
}

interface Scored {
  file: string
  index: number
  score: number
  sum: HistoryRow
  /** Present when the scan already held it. */
  text?: string
}

const byScore = (a: Scored, b: Scored): number => b.score - a.score || a.index - b.index

function scoreMeeting(read: Read, terms: readonly string[]): number {
  const title = read.foldedTitle ?? foldSearchText(read.sum.title)
  const names = read.foldedParticipants ?? foldSearchText(read.sum.participants.join(' '))
  const words = wordsOf(read)
  let score = 0
  for (const t of terms) score += (title.includes(t) ? 3 : 0) + (names.includes(t) ? 1 : 0) + countTerm(words, t)
  return score
}

/** Keyword search across saved meetings; returns the best scored hits with a snippet, and how many matched. */
export async function searchMeetings(query: string, signal?: AbortSignal): Promise<RecallSearchResult> {
  const stopped: RecallSearchResult = { hits: [], total: 0 }
  await migrateAsksIfInstalled().catch(() => undefined)
  const folder = resolveMeetingsFolder(getSettings())
  const terms = parseSearchTerms(query)
  if (!terms.length) return stopped
  const files = await meetingFiles(folder, signal)
  if (signal?.aborted) return stopped
  keepOnlyCachedMeetings(folder, files)
  // Only the best matches so far are held, so a term every meeting contains does not hold every body at once.
  let best: Scored[] = []
  let total = 0
  const collect = (read: Read | null, index: number): void => {
    // A locked, not-downloaded, or unavailable row has an empty body and a status title
    // ("Locked — acme"). The title bonus would publish that label as if it were recall text.
    if (!read || isUnreadableRecallRow(read.sum)) return
    const score = scoreMeeting(read, terms)
    if (score === 0) return
    // A title-only hit whose label is a stub is not a prior, even if the row was not flagged.
    if (!wordsOf(read).length && coachPastFromRecall({ hits: [{ ...read.sum, snippet: '', score }] }) === null) return
    total += 1
    best.push({ file: files[index] as string, index, score, sum: read.sum, text: read.text })
    if (best.length >= 2 * RECALL_SEARCH_RESULT_CAP) best = best.sort(byScore).slice(0, RECALL_SEARCH_RESULT_CAP)
  }
  await mapMeetings(folder, files, 'words', collect, signal)
  if (signal?.aborted) return stopped
  const top = best.sort(byScore).slice(0, RECALL_SEARCH_RESULT_CAP)
  // The bodies the scan did not hold, fetched together: one classify for all of them.
  const unheld = top.filter((found) => found.text === undefined)
  if (unheld.length > 0) {
    const fetched = await readMeetings(
      folder,
      unheld.map((found) => found.file),
      signal
    )
    unheld.forEach((found, i) => (found.text = fetched[i]?.text))
  }
  const hits: RecallHit[] = []
  for (const found of top) {
    await breathe()
    if (signal?.aborted) return stopped
    const body = stripMeetingFrontmatter(found.text ?? '')
    hits.push({ ...found.sum, snippet: snippetOf(body, terms), score: found.score })
  }
  return { hits, total }
}

/** The IPC search: a newer keystroke stops the one still running, whose caller gets no hits. */
export function searchMeetingsLatest(query: string): Promise<RecallSearchResult> {
  activeSearch?.abort()
  const search = (activeSearch = new AbortController())
  return searchMeetings(query, search.signal).finally(() => {
    if (activeSearch === search) activeSearch = null
  })
}
