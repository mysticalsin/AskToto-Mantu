/**
 * Read-only, idempotent history importers for Zoom local recordings, transcript folders,
 * and external dictation archives (flow.sqlite, JSON, CSV). Uses node:fs/promises exclusively.
 */
import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'

export interface ImportOptions {
  existingHashes?: ReadonlySet<string>
  maxDepth?: number
  recursive?: boolean
}

export interface ImportedZoomMeeting {
  id: string
  contentHash: string
  title: string
  recordedAt: string | null
  folderPath: string
  audioPath: string | null
  chatPath: string | null
  transcriptPath: string | null
  transcriptText: string
  /** When each transcript line starts in the recording. */
  cueMs?: number[]
  chatText: string
  source: 'zoom-local'
}

export interface ImportedTranscriptItem {
  id: string
  contentHash: string
  title: string
  format: 'md' | 'txt' | 'vtt' | 'srt'
  filePath: string
  text: string
  cueMs?: number[]
  createdAt: string
  source: 'transcript-folder'
}

export interface ImportedDictationEntry {
  id: string
  contentHash: string
  text: string
  rawText?: string
  /** When it was dictated; absent for a row whose time is missing or unreadable. */
  createdAt?: string
  appName?: string
  language?: string
  durationMs?: number
  source: 'external-dictation-archive'
}

export interface ImportBatchResult<T> {
  items: T[]
  skipped: number
  /** Files or archive rows with no words in them: neither imported nor already imported. */
  empty?: number
  /** Recordings with audio and no transcript or chat: not imported, and tried again next time. */
  untranscribed?: number
  scanned: number
  errors: string[]
}

/** The dictation rows of a database, or null when it has no table of them. */
export type DictationSqliteReader = (filePath: string) => Promise<readonly Record<string, unknown>[] | null>

/** The names a row or a database column may carry each value under, the preferred one first. */
export const DICTATION_FIELDS = {
  text: ['formattedText', 'formatted_text', 'text', 'transcript', 'content', 'body', 'asrText', 'asr_text'],
  rawText: ['asrText', 'asr_text', 'rawText', 'raw_text'],
  createdAt: ['timestamp', 'createdAt', 'created_at', 'date', 'recorded_at'],
  appName: ['appName', 'app_name', 'app', 'target_app', 'bundleId', 'bundle_id'],
  language: ['language', 'lang'],
  durationMs: ['durationMs', 'duration_ms'],
  durationSec: ['duration', 'duration_seconds']
} as const

const TRANSCRIPT_EXTS = new Set(['.md', '.txt', '.vtt', '.srt'])
const ZOOM_DATE_RE = /^(\d{4}-\d{2}-\d{2})[ T_](\d{2})\.(\d{2})\.(\d{2})(?:\s+(.+))?$/
const TIMECODE_RE = /^(?:\d+:)?\d{1,2}:\d{2}[.,]\d{3}\s*-->\s*(?:\d+:)?\d{1,2}:\d{2}[.,]\d{3}/
const VTT_VOICE_RE = /^<v(?:\.[^>\s]+)?\s+([^>]+)>(.*)$/i
const VTT_META_RE = /^(?:WEBVTT|Kind:|Language:)/
const VTT_BLOCK_RE = /^(?:NOTE|STYLE|REGION)(?:\s|$)/

const errMsg = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const readText = (filePath: string | null): Promise<string> =>
  filePath ? readFile(filePath, 'utf8') : Promise.resolve('')
/** A title with fewer than three letters is not kept by History, so a file called only by its date gets a word. */
const titled = (title: string, kind: string): string =>
  (title.match(/\p{L}/gu) ?? []).length >= 3 ? title : `${kind} ${title}`.trim()

function sha256(parts: readonly string[]): string {
  const hash = createHash('sha256')
  for (const part of parts) hash.update(part).update('\0')
  return hash.digest('hex')
}

const cueStartMs = (timecode: string): number => {
  const clock = timecode.split('-->')[0]!.trim().replace(',', '.')
  return Math.round(1000 * clock.split(':').reduce((sum, part) => sum * 60 + Number(part), 0))
}

/** The spoken lines of a subtitle file, and for each one when its cue starts. */
function parseSubtitles(raw: string, isVtt: boolean): { text: string; cueMs: number[] } {
  const out: string[] = []
  const cueMs: number[] = []
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  let at = 0
  let blockStart = true
  let skipping = false
  const keep = (line: string): void => {
    out.push(line)
    cueMs.push(at)
  }
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim()
    if (!trimmed) {
      blockStart = true
      skipping = false
      continue
    }
    const first = blockStart
    blockStart = false
    // A note or style block runs to the next blank line.
    if (isVtt && first && VTT_BLOCK_RE.test(trimmed)) skipping = true
    if (skipping) continue
    if (TIMECODE_RE.test(trimmed)) {
      at = cueStartMs(trimmed)
      continue
    }
    // A cue's own name, a number or any text, sits between a blank line and its timecode.
    if (/^\d+$/.test(trimmed) || (first && TIMECODE_RE.test(lines[index + 1]?.trim() ?? ''))) continue
    if (isVtt && VTT_META_RE.test(trimmed)) continue
    if (isVtt) {
      const voice = VTT_VOICE_RE.exec(trimmed)
      if (voice) {
        const spoken = voice[2]
          .replace(/<\/v>/gi, '')
          .replace(/<[^>]+>/g, '')
          .trim()
        if (spoken) keep(`${voice[1].trim()}: ${spoken}`)
        continue
      }
    }
    const clean = trimmed.replace(/<[^>]+>/g, '').trim()
    if (clean) keep(clean)
  }
  return { text: out.join('\n'), cueMs }
}

export const parseWebVtt = (raw: string): string => parseSubtitles(raw, true).text
export const parseSrt = (raw: string): string => parseSubtitles(raw, false).text

function stripLeadingFrontmatter(raw: string): string {
  const norm = raw.replace(/\r\n/g, '\n')
  if (!norm.startsWith('---\n')) return norm.trim()
  const closeIdx = norm.indexOf('\n---\n', 4)
  return closeIdx < 0 ? norm.trim() : norm.slice(closeIdx + 5).trim()
}

/** Scans Zoom local recording folders read-only with deterministic content hashing. */
export async function scanZoomRecordings(
  rootDir: string,
  options: ImportOptions = {}
): Promise<ImportBatchResult<ImportedZoomMeeting>> {
  const items: ImportedZoomMeeting[] = []
  const errors: string[] = []
  const seen = new Set<string>(options.existingHashes ?? [])
  const maxDepth = options.maxDepth ?? 2
  let skipped = 0
  let empty = 0
  let untranscribed = 0
  let scanned = 0

  async function walk(dirPath: string, depth: number): Promise<void> {
    const entries = await readdir(dirPath, { withFileTypes: true }).catch((error: unknown) => {
      errors.push(`Could not read ${dirPath}: ${errMsg(error)}`)
      return null
    })
    if (!entries) return

    let audioPath: string | null = null
    let fallbackAudio: string | null = null
    let chatPath: string | null = null
    let transcriptPath: string | null = null
    const subdirs: string[] = []

    for (const entry of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(dirPath, entry.name)
      if (entry.isDirectory()) subdirs.push(full)
      else if (entry.isFile()) {
        const lower = entry.name.toLowerCase()
        if (lower === 'audio_only.m4a') audioPath = full
        else if (!fallbackAudio && (lower.endsWith('.m4a') || (lower.startsWith('zoom_') && lower.endsWith('.mp4'))))
          fallbackAudio = full
        else if (lower === 'meeting_saved_chat.txt' || (!chatPath && lower.includes('chat') && lower.endsWith('.txt')))
          chatPath = full
        else if (!transcriptPath && lower.endsWith('.vtt')) transcriptPath = full
      }
    }

    const resolvedAudio = audioPath ?? fallbackAudio
    if (resolvedAudio || chatPath || transcriptPath) {
      scanned += 1
      // A part that gives no answer is not a missing one: the whole folder waits for the next import.
      const read = await Promise.all([
        readText(transcriptPath),
        readText(chatPath),
        resolvedAudio ? stat(resolvedAudio).then((s) => String(s.size)) : Promise.resolve('0')
      ]).catch((error: unknown) => {
        errors.push(`Could not read ${dirPath}: ${errMsg(error)}`)
        return null
      })
      if (!read) return
      const [rawVtt, rawChat, audioSize] = read
      const { text: transcriptText, cueMs } = parseSubtitles(rawVtt, true)
      const chatText = rawChat.trim()
      const folderName = basename(dirPath)
      const match = ZOOM_DATE_RE.exec(folderName.trim())
      const recordedAt = match ? `${match[1]}T${match[2]}:${match[3]}:${match[4]}Z` : null
      const title = titled(match ? (match[5] ?? '').trim() || match[1]! : folderName.trim(), 'Zoom Recording')
      const contentHash = sha256(['zoom-meeting', folderName, audioSize, transcriptText, chatText])
      if (seen.has(contentHash)) skipped += 1
      else if (!transcriptText && !chatText) {
        // No words to save. The hash is not kept, so a transcript added later is imported.
        if (resolvedAudio) untranscribed += 1
        else empty += 1
      } else {
        seen.add(contentHash)
        items.push({
          id: `zoom-${contentHash.slice(0, 16)}`,
          contentHash,
          title,
          recordedAt,
          folderPath: dirPath,
          audioPath: resolvedAudio,
          chatPath,
          transcriptPath,
          transcriptText,
          cueMs,
          chatText,
          source: 'zoom-local'
        })
      }
      return
    }
    if (depth < maxDepth) {
      for (const sub of subdirs) await walk(sub, depth + 1)
    }
  }

  await walk(rootDir, 0)
  return { items, skipped, empty, untranscribed, scanned, errors }
}

function extractTitleFromText(text: string, fallbackStem: string): string {
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const heading = /^#{1,3}\s+(.+)$/.exec(trimmed)
    if (heading?.[1]) return titled(heading[1].trim(), 'Imported Transcript')
    break
  }
  return titled(fallbackStem.replace(/[_-]+/g, ' ').trim(), 'Imported Transcript')
}

/** Imports .md, .txt, .vtt, and .srt files read-only into normalized transcript items. */
export async function importTranscriptFolder(
  dirPath: string,
  options: ImportOptions = {}
): Promise<ImportBatchResult<ImportedTranscriptItem>> {
  const items: ImportedTranscriptItem[] = []
  const errors: string[] = []
  const seen = new Set<string>(options.existingHashes ?? [])
  const recursive = options.recursive ?? true
  let skipped = 0
  let empty = 0
  let scanned = 0

  async function walk(currentDir: string): Promise<void> {
    const entries = await readdir(currentDir, { withFileTypes: true }).catch((error: unknown) => {
      errors.push(`Could not read ${currentDir}: ${errMsg(error)}`)
      return null
    })
    if (!entries) return

    for (const entry of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
      const fullPath = join(currentDir, entry.name)
      if (entry.isDirectory()) {
        if (recursive && !entry.name.startsWith('.')) await walk(fullPath)
        continue
      }
      const ext = extname(entry.name).toLowerCase()
      if (!entry.isFile() || !TRANSCRIPT_EXTS.has(ext)) continue
      scanned += 1
      try {
        const [raw, info] = await Promise.all([readFile(fullPath, 'utf8'), stat(fullPath)])
        const format = ext.slice(1) as ImportedTranscriptItem['format']
        const subtitles = format === 'vtt' || format === 'srt' ? parseSubtitles(raw, format === 'vtt') : null
        const text = subtitles?.text ?? stripLeadingFrontmatter(raw)
        if (!text.trim()) {
          empty += 1
          continue
        }
        const contentHash = sha256(['transcript-meeting', format, text])
        if (seen.has(contentHash)) {
          skipped += 1
          continue
        }
        seen.add(contentHash)
        items.push({
          id: `doc-${contentHash.slice(0, 16)}`,
          contentHash,
          title: extractTitleFromText(text, basename(entry.name, ext)),
          format,
          filePath: fullPath,
          text,
          ...(subtitles ? { cueMs: subtitles.cueMs } : {}),
          createdAt: new Date(info.mtimeMs).toISOString(),
          source: 'transcript-folder'
        })
      } catch (error) {
        errors.push(`Could not read ${fullPath}: ${errMsg(error)}`)
      }
    }
  }

  await walk(dirPath)
  return { items, skipped, empty, scanned, errors }
}

function pickString(row: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = row[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return undefined
}

function parseTimestampIso(value: unknown): string | undefined {
  const num =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())
        ? Number(value.trim())
        : Number.NaN
  if (Number.isFinite(num)) {
    const d = new Date(num > 1e12 ? num : num * 1000)
    if (!Number.isNaN(d.getTime())) return d.toISOString()
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value.trim())
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString()
  }
  return undefined
}

// No dictation program is older than this: a smaller number (0 for "no time", 20261105 read as seconds) is no time.
const EARLIEST_DICTATION_MS = Date.UTC(2000, 0, 1)

/** The time to show for a row. A date with no time of day is that day where the person is, not midnight in UTC. */
function dictatedAt(value: unknown, iso: string | undefined): string | undefined {
  if (!iso || Date.parse(iso) < EARLIEST_DICTATION_MS) return undefined
  const day = typeof value === 'string' ? value.trim() : ''
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00:00`).toISOString() : iso
}

const firstValue = (row: Record<string, unknown>, keys: readonly string[]): unknown =>
  keys.map((key) => row[key]).find((value) => value !== undefined && value !== null)

function parseDurationMs(row: Record<string, unknown>): number | undefined {
  const msVal = Number(firstValue(row, DICTATION_FIELDS.durationMs))
  if (Number.isFinite(msVal) && msVal >= 0) return Math.round(msVal)
  const secVal = Number(firstValue(row, DICTATION_FIELDS.durationSec))
  return Number.isFinite(secVal) && secVal >= 0 ? Math.round(secVal * 1000) : undefined
}

/** Normalizes external dictation database (flow.sqlite) or export rows without duplicating records. */
export function parseDictationSqliteArchive(
  rows: readonly Record<string, unknown>[],
  options: ImportOptions = {}
): ImportBatchResult<ImportedDictationEntry> {
  const items: ImportedDictationEntry[] = []
  const seen = new Set<string>(options.existingHashes ?? [])
  let skipped = 0
  let empty = 0

  for (const row of rows) {
    const text = pickString(row, DICTATION_FIELDS.text)
    if (!text) {
      empty += 1
      continue
    }
    const rawText = pickString(row, DICTATION_FIELDS.rawText)
    const time = firstValue(row, DICTATION_FIELDS.createdAt)
    const readIso = parseTimestampIso(time)
    const createdAt = dictatedAt(time, readIso)
    const appName = pickString(row, DICTATION_FIELDS.appName)
    const language = pickString(row, DICTATION_FIELDS.language)
    const durationMs = parseDurationMs(row)
    // Hashed on the time as it was always read, the epoch for none, so a row imported before is still known.
    const contentHash = sha256(['external-dictation-archive', readIso ?? new Date(0).toISOString(), text])
    if (seen.has(contentHash)) {
      skipped += 1
      continue
    }
    seen.add(contentHash)
    items.push({
      id: `dict-${contentHash.slice(0, 16)}`,
      contentHash,
      text,
      ...(rawText && rawText !== text ? { rawText } : {}),
      ...(createdAt ? { createdAt } : {}),
      ...(appName ? { appName } : {}),
      ...(language ? { language } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      source: 'external-dictation-archive'
    })
  }
  return { items, skipped, empty, scanned: rows.length, errors: [] }
}

function parseCsvRows(raw: string): Record<string, unknown>[] {
  const rows: string[][] = []
  let cur: string[] = []
  let field = ''
  let inQuotes = false
  const text = raw.replace(/\r\n/g, '\n')
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"'
        i += 1
      } else if (ch === '"') inQuotes = false
      else field += ch
    } else if (ch === '"') inQuotes = true
    else if (ch === ',') {
      cur.push(field)
      field = ''
    } else if (ch === '\n') {
      cur.push(field)
      if (cur.some((c) => c.trim())) rows.push(cur)
      cur = []
      field = ''
    } else field += ch
  }
  cur.push(field)
  if (cur.some((c) => c.trim())) rows.push(cur)
  if (rows.length < 2) return []
  const headers = rows[0].map((h) => h.trim())
  return rows.slice(1).map((cols) => Object.fromEntries(headers.filter(Boolean).map((h, i) => [h, cols[i] ?? ''])))
}

/** Read-only importer for an external dictation database (flow.sqlite) or JSON/CSV archive. */
export async function importDictationArchive(
  filePath: string,
  sqliteReader?: DictationSqliteReader,
  options: ImportOptions = {}
): Promise<ImportBatchResult<ImportedDictationEntry>> {
  const ext = extname(filePath).toLowerCase()
  try {
    if (ext.startsWith('.sqlite') || ext === '.db') {
      if (!sqliteReader)
        return {
          items: [],
          skipped: 0,
          scanned: 0,
          errors: ['No SQLite reader is configured for external dictation database (flow.sqlite) imports.']
        }
      const refused = (why: string): ImportBatchResult<ImportedDictationEntry> => ({
        items: [],
        skipped: 0,
        scanned: 0,
        errors: [`${basename(filePath)} ${why}`]
      })
      const rows = await sqliteReader(filePath).catch(() => undefined)
      if (rows === undefined) return refused('could not be read. It may be damaged, locked or not a database.')
      if (rows === null) return refused('holds no table of dictations.')
      return parseDictationSqliteArchive(rows, options)
    }
    const raw = await readFile(filePath, 'utf8')
    if (ext === '.json') {
      const parsed: unknown = JSON.parse(raw)
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object'
          ? ((parsed as Record<string, unknown>).items ??
            (parsed as Record<string, unknown>).entries ??
            (parsed as Record<string, unknown>).history ??
            (parsed as Record<string, unknown>).dictations ??
            [])
          : []
      const rows = Array.isArray(list)
        ? list.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
        : []
      return parseDictationSqliteArchive(rows, options)
    }
    if (ext === '.csv') return parseDictationSqliteArchive(parseCsvRows(raw), options)
    return {
      items: [],
      skipped: 0,
      scanned: 0,
      errors: [`Unsupported external dictation archive format: ${ext || 'unknown'}`]
    }
  } catch (error) {
    // The card shows this as it stands: the file's name, and none of the parser's words or folders.
    const why = error instanceof SyntaxError ? ' It is not a complete JSON file.' : ''
    return { items: [], skipped: 0, scanned: 0, errors: [`${basename(filePath)} could not be read.${why}`] }
  }
}
