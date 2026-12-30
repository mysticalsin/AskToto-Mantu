/**
 * Chronological Daily Work Digest builder.
 *
 * Combines meetings, quick voice memos, and dictations for a single date
 * (`YYYY-MM-DD`) into tidy 15-minute timeline blocks with word counts and a
 * clean markdown output ready for 1-click copy.
 */
import {
  digestWordTotal,
  type DailyDigestBlock,
  type DailyDigestEntry,
  type DailyDigestSummary,
  type VoiceMemoRecord
} from '@shared/meeting-workflows'
import { spokenWordCount } from '../meetings/legacy-transcript'

export interface DigestMeetingItem {
  id: string
  title: string
  timestamp: string
  text?: string
  wordCount?: number
  durationSec?: number
  /** Its words could not be read just now, so they are not counted. */
  unread?: boolean
}

export interface DigestDictationItem {
  id: string
  title?: string
  timestamp: string
  text: string
  wordCount?: number
  durationSec?: number
}

export interface BuildDailyDigestInput {
  date: string
  meetings?: readonly DigestMeetingItem[]
  memos?: readonly VoiceMemoRecord[]
  dictations?: readonly DigestDictationItem[]
}

const FIFTEEN_MIN_MS = 15 * 60_000

export function countWords(text?: string): number {
  if (!text) return 0
  const trimmed = text.trim()
  if (!trimmed) return 0
  return trimmed.split(/\s+/).length
}

function makePreview(text?: string, maxChars = 180): string | undefined {
  if (!text) return undefined
  const collapsed = text.replace(/\s+/g, ' ').trim()
  if (!collapsed) return undefined
  return collapsed.length > maxChars ? `${collapsed.slice(0, maxChars - 3).trim()}...` : collapsed
}

/** YYYY-MM-DD of this computer's own day. */
export function localDay(at: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
}

/** A 'Z' timestamp names an instant, so its day and clock are local ones. One without it already is local. */
const isUtc = (timestamp: string): boolean => /T.*Z$/i.test(timestamp)

function digestDay(timestamp: string): string | null {
  if (isUtc(timestamp) && !Number.isNaN(Date.parse(timestamp))) return localDay(new Date(timestamp))
  const isoPrefix = timestamp.match(/^(\d{4}-\d{2}-\d{2})/)
  if (isoPrefix) return isoPrefix[1]
  const parsed = Date.parse(timestamp)
  if (Number.isNaN(parsed)) return null
  return localDay(new Date(parsed))
}

/**
 * The saved meetings of one day with the words said in each. Only the files of that day are opened: most PCs are
 * weak. A meeting whose body cannot be read just now (a cloud or locked file) has no count, never a count of 0.
 */
export async function meetingsOfDay(
  day: string,
  rows: ReadonlyArray<{ file: string; title?: string; date?: string; durationMin?: number }>,
  read: (files: string[]) => Promise<ReadonlyArray<{ text: string } | null>>
): Promise<DigestMeetingItem[]> {
  const now = new Date().toISOString()
  const ofDay = rows.filter((row) => digestDay(row.date || now) === day)
  const bodies = await read(ofDay.map((row) => row.file))
  return ofDay.map((row, i) => {
    const text = bodies[i]?.text
    return {
      // The count only: no transcript text goes into the digest's preview.
      ...(text ? { wordCount: spokenWordCount(text) } : { unread: true }),
      id: row.file,
      title: row.title || 'Meeting',
      timestamp: row.date || now,
      durationSec: typeof row.durationMin === 'number' ? row.durationMin * 60 : undefined
    }
  })
}

function extractTimeSlot(timestamp: string): {
  slotStart: string
  slotEnd: string
  slotStartMs: number
  sortMs: number
} | null {
  const parsed = Date.parse(timestamp)
  if (Number.isNaN(parsed)) return null

  // Preserve the wall-clock HH:MM present in the ISO string when available so local offsets stay readable
  const hhmm = timestamp.match(/T(\d{2}):(\d{2})/)
  let hours: number
  let minutes: number
  if (hhmm && !isUtc(timestamp)) {
    hours = Number.parseInt(hhmm[1], 10)
    minutes = Number.parseInt(hhmm[2], 10)
  } else {
    const d = new Date(parsed)
    hours = d.getHours()
    minutes = d.getMinutes()
  }

  const slotMinute = Math.floor(minutes / 15) * 15
  const startTotalMin = hours * 60 + slotMinute
  const endTotalMin = startTotalMin + 15
  const formatMin = (total: number): string => {
    const h = Math.floor(total / 60)
    const m = total % 60
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  }

  const slotStartMs = Math.floor(parsed / FIFTEEN_MIN_MS) * FIFTEEN_MIN_MS

  return {
    slotStart: formatMin(startTotalMin),
    slotEnd: formatMin(endTotalMin),
    slotStartMs,
    sortMs: parsed
  }
}

function kindLabel(kind: DailyDigestEntry['kind']): string {
  if (kind === 'meeting') return 'Meeting'
  if (kind === 'memo') return 'Voice Memo'
  return 'Dictation'
}

/** A sum that leaves out an unread meeting is never shown as the whole. */
function wordsLabel(entries: readonly DailyDigestEntry[]): string {
  const { count, partial } = digestWordTotal(entries)
  if (!partial) return String(count)
  return count ? `at least ${count}` : 'not read'
}

export function formatDailyDigestMarkdown(summary: Omit<DailyDigestSummary, 'markdown'>): string {
  const lines: string[] = [
    `# Daily Digest (${summary.date})`,
    '',
    `Meetings: ${summary.meetingCount} | Voice Memos: ${summary.memoCount} | Dictations: ${summary.dictationCount} | Words: ${wordsLabel(summary.blocks.flatMap((block) => block.entries))}`
  ]

  if (summary.blocks.length === 0) {
    lines.push('', 'No captured activity for this day.')
    return `${lines.join('\n')}\n`
  }

  for (const block of summary.blocks) {
    const words = wordsLabel(block.entries)
    const heading = words === 'not read' ? 'words not read' : `${words} words`
    lines.push('', `## ${block.slotStart} - ${block.slotEnd} (${heading})`)
    for (const entry of block.entries) {
      const durationSuffix =
        typeof entry.durationSec === 'number' && entry.durationSec > 0
          ? `, ${Math.max(1, Math.round(entry.durationSec / 60))}m`
          : ''
      const count = entry.wordCount === undefined ? 'words not read' : `${entry.wordCount} words`
      lines.push(`- [${kindLabel(entry.kind)}] ${entry.title} (${count}${durationSuffix})`)
      if (entry.preview) {
        lines.push(`  ${entry.preview}`)
      }
    }
  }

  return `${lines.join('\n')}\n`
}

/**
 * Pure builder: collects meetings, voice memos, and dictations for `date`
 * (`YYYY-MM-DD`), groups them chronologically into 15-minute timeline blocks,
 * computes totals, and renders markdown.
 */
export function buildDailyDigest(input: BuildDailyDigestInput): DailyDigestSummary {
  const targetDate = input.date.trim()
  const collected: Array<{
    entry: DailyDigestEntry
    slotStart: string
    slotEnd: string
    slotStartMs: number
    sortMs: number
  }> = []

  let meetingCount = 0
  let memoCount = 0
  let dictationCount = 0

  for (const m of input.meetings ?? []) {
    if (digestDay(m.timestamp) !== targetDate) continue
    const slot = extractTimeSlot(m.timestamp)
    if (!slot) continue
    meetingCount += 1
    collected.push({
      ...slot,
      entry: {
        id: m.id,
        kind: 'meeting',
        title: m.title.trim() || 'Untitled meeting',
        timestamp: m.timestamp,
        wordCount: m.unread ? undefined : (m.wordCount ?? countWords(m.text)),
        durationSec: m.durationSec,
        preview: makePreview(m.text)
      }
    })
  }

  for (const memo of input.memos ?? []) {
    if (digestDay(memo.createdAt) !== targetDate) continue
    const slot = extractTimeSlot(memo.createdAt)
    if (!slot) continue
    memoCount += 1
    collected.push({
      ...slot,
      entry: {
        id: memo.id,
        kind: 'memo',
        title: memo.title.trim() || 'Voice memo',
        timestamp: memo.createdAt,
        wordCount: countWords(memo.transcript),
        durationSec: memo.durationSec,
        preview: makePreview(memo.transcript)
      }
    })
  }

  for (const dict of input.dictations ?? []) {
    if (digestDay(dict.timestamp) !== targetDate) continue
    const slot = extractTimeSlot(dict.timestamp)
    if (!slot) continue
    dictationCount += 1
    const fallbackTitle = makePreview(dict.text, 60) || 'Dictation'
    collected.push({
      ...slot,
      entry: {
        id: dict.id,
        kind: 'dictation',
        title: dict.title?.trim() || fallbackTitle,
        timestamp: dict.timestamp,
        wordCount: dict.wordCount ?? countWords(dict.text),
        durationSec: dict.durationSec,
        preview: makePreview(dict.text)
      }
    })
  }

  collected.sort((a, b) => a.sortMs - b.sortMs || a.entry.id.localeCompare(b.entry.id))

  const blockMap = new Map<string, DailyDigestBlock>()
  for (const item of collected) {
    const key = `${item.slotStart}-${item.slotEnd}`
    const existing = blockMap.get(key)
    if (existing) {
      existing.entries.push(item.entry)
      existing.wordCount += item.entry.wordCount ?? 0
    } else {
      blockMap.set(key, {
        slotStart: item.slotStart,
        slotEnd: item.slotEnd,
        slotStartMs: item.slotStartMs,
        wordCount: item.entry.wordCount ?? 0,
        entries: [item.entry]
      })
    }
  }

  const blocks = [...blockMap.values()].sort((a, b) => a.slotStart.localeCompare(b.slotStart))
  const totalWords = blocks.reduce((acc, block) => acc + block.wordCount, 0)

  const base: Omit<DailyDigestSummary, 'markdown'> = {
    date: targetDate,
    meetingCount,
    memoCount,
    dictationCount,
    totalWords,
    blocks
  }

  return {
    ...base,
    markdown: formatDailyDigestMarkdown(base)
  }
}
