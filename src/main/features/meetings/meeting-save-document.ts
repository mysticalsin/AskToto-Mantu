import type { SaveMeeting } from '@shared/ipc'
import { classifyMeetingMode, foldedModeId } from '@shared/meeting-mode'
import { measuredDurationMs } from '@shared/meeting-duration'
import { MARK_NOTE_MAX, type MeetingMark } from '@shared/meeting-marks'
import { serializeSpeechRoute, type SpeechRoute } from '@shared/speech-route'
import { escapeSpeechMarkers } from './speech-provenance'
import { savedRevisionFrontmatter } from './transcript-checkpoint-binding'

/** YAML line breaks. Folding only LF left a lone CR, and never touched NEL (U+0085) or the
 *  Unicode line/paragraph separators (U+2028, U+2029). CRLF is one break. */
const YAML_LINE_BREAK = /\r\n|[\n\r\u0085\u2028\u2029]/g

const foldYamlLineBreak = (text: string): string => text.replace(YAML_LINE_BREAK, ' ')

const yamlSafe = (text: string): string => foldYamlLineBreak(text.replace(/\\/g, '\\\\').replace(/"/g, '\\"'))

/** A duration plain scalar. Anything that is not a finite number is `0`, so a break
 *  in the value cannot open another YAML line. */
function yamlDuration(value: number): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '0'
  return String(value)
}

/** Full local-clock offset, so floor(value/1000) is h*3600+m*60+s. No spaces: the reader rejects them. */
function fullOffsetMs(t: number): number {
  const date = new Date(t)
  return date.getHours() * 3_600_000 + date.getMinutes() * 60_000 + date.getSeconds() * 1_000 + date.getMilliseconds()
}

function offsetFrontmatter(lines: readonly { t: number }[]): string[] {
  if (lines.length === 0) return []
  const offsets = lines.map((line) => fullOffsetMs(line.t))
  // A non-finite timestamp becomes NaN in the array and would be stored in the meeting file.
  if (offsets.some((ms) => !Number.isSafeInteger(ms))) return []
  return offsets.some((ms) => ms % 1000 !== 0) ? [`offset_ms: [${offsets.join(',')}]`] : []
}

/** `modesUsed: [a, b]` in order of first use, ids only (non-id characters dropped, deduplicated); absent when none. */
export function modesUsedFrontmatter(modes: readonly string[] | undefined): string[] {
  const ids = [
    ...new Set(
      (modes ?? [])
        .map((id) => foldedModeId(id.trim()))
        .map((id) => id.replace(/[^A-Za-z0-9_.-]/g, ''))
        .filter(Boolean)
    )
  ]
  return ids.length ? [`modesUsed: [${ids.join(', ')}]`] : []
}

/** Deterministic local 24-hour clock time (HH:MM:SS), independent of host locale quirks (e.g. en-CA "p.m."). */
function localClockTime(t: number): string {
  if (typeof t !== 'number' || !Number.isFinite(t)) return '00:00:00'
  const d = new Date(t)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

/** `## Scratchpad notes`: the person's own words, one line each, kept also when only the summary is. */
export function notesSection(notes: readonly string[]): string {
  if (notes.length === 0) return ''
  return `## Scratchpad notes\n\n${notes.map((note) => `- ${note}`).join('\n')}\n\n`
}

/** `## Marked moments`: one line per mark, local clock time then the note. Never for a summary-only meeting. */
export function marksSection(marks: readonly MeetingMark[], summaryOnly: boolean): string {
  if (summaryOnly || marks.length === 0) return ''
  const rows = marks.map((m) => {
    const time = localClockTime(m.t)
    const note = m.note
      .replace(/[\r\n]+/g, ' ')
      .replace(/^#+\s*/, '')
      .slice(0, MARK_NOTE_MAX)
      .trim()
    return note ? `- ${time}: ${note}` : `- ${time}`
  })
  return `## Marked moments\n\n${rows.join('\n')}\n\n`
}

/** Final-save projection. The existing encrypted writer still owns the one atomic file. Its only input outside
 *  `input` is the bound transcript revision (WP03-S03), written in the same atomic write. */
export function buildMeetingSaveDocument(input: {
  meeting: SaveMeeting
  title: string
  /** The title is the meeting's own first words: the summary may replace it. */
  titleFromSpeech?: boolean
  mode: string
  started: number
  durationMin: number
  participants: string[]
  tags: string[]
  summaryOnly: boolean
  transcript: string
  /** Present only when the meeting continued on the on-device backup (LS-2); older meetings carry no such line. */
  speechRoute?: SpeechRoute
  /** The calendar event the recording was booked as when it started, by its name in the calendar memory. */
  calendarEvent?: string
  /** Moments the owner marked during the meeting; the section is absent when there are none. */
  marks?: readonly MeetingMark[]
  /** The meeting's scratchpad. Ahead of the summary, so it is never part of what is sent or published as one. */
  notes?: readonly string[]
  /** Opaque marks that let owners come back once the voices are named (recap-task-owners.ts). */
  taskLines?: string | null
}): string {
  const { meeting: m, title, mode, started, durationMin, participants, tags, summaryOnly, transcript } = input
  const minutes = yamlDuration(durationMin)
  const measuredMs = measuredDurationMs(m.durationMs)
  const savedMode = classifyMeetingMode({ mode, title }).mode
  const headingTitle = foldYamlLineBreak(title)
  const frontmatter = [
    '---',
    summaryOnly ? 'type: meeting-summary' : 'type: meeting-transcript',
    'source: Métis',
    `mode: "${yamlSafe(savedMode)}"`,
    ...modesUsedFrontmatter(m.modesUsed),
    `date: ${new Date(started).toISOString()}`,
    `title: "${yamlSafe(title)}"`,
    ...(input.titleFromSpeech ? ['title_from: speech'] : []),
    `participants: [${participants.map(yamlSafe).join(', ')}]`,
    `duration_min: ${minutes}`,
    ...(measuredMs !== undefined ? [`duration_ms: ${yamlDuration(measuredMs)}`] : []),
    ...offsetFrontmatter(summaryOnly ? [] : m.lines),
    `lines: ${summaryOnly ? 0 : m.lines.length}`,
    ...(m.recapStatus ? [`recap_status: ${m.recapStatus}`] : []),
    ...(tags.length ? [`topics: [${tags.map(yamlSafe).join(', ')}]`] : []),
    ...(summaryOnly ? ['retention: summary-only'] : []),
    ...(input.calendarEvent ? [`calendar_event: "${input.calendarEvent}"`] : []),
    ...(input.speechRoute ? [`speech_route: "${serializeSpeechRoute(input.speechRoute)}"`] : []),
    ...savedRevisionFrontmatter(started, summaryOnly),
    ...(input.taskLines ? [`task_lines: ${input.taskLines}`] : []),
    'status: ready-for-followup',
    '---',
    ''
  ].join('\n')
  const speaks = m.lines.some((line) => line.speech)
  const recap = speaks ? escapeSpeechMarkers(m.recap) : m.recap
  const pad = notesSection(input.notes ?? [])
  return (
    frontmatter +
    `# ${headingTitle}\n\n_${new Date(started).toLocaleString()} · ${savedMode} · ${minutes} min · Métis_\n\n` +
    (speaks ? escapeSpeechMarkers(pad) : pad) +
    (recap ? `## Notes & follow-ups\n\n${recap}\n\n` : '') +
    marksSection(input.marks ?? [], summaryOnly) +
    (summaryOnly
      ? '## Retention\n\n_Summary/action record — full transcript not retained under managed enterprise profile._\n'
      : `## Full transcript\n\n${transcript || '_No speech captured._'}\n`)
  )
}
