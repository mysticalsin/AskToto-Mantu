import type { SaveMeeting } from '@shared/ipc'
import { measuredDurationMs } from '@shared/meeting-duration'
import { MARK_NOTE_MAX, type MeetingMark } from '@shared/meeting-marks'
import { serializeSpeechRoute, type SpeechRoute } from '@shared/speech-route'
import { localSpeakerNotes } from './speaker-notes'
import { escapeSpeechMarkers } from './speech-provenance'
import { savedRevisionFrontmatter } from './transcript-checkpoint-binding'

const yamlSafe = (text: string): string => text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ')

/** Full local-clock offset, so floor(value/1000) is h*3600+m*60+s. No spaces: the reader rejects them. */
function fullOffsetMs(t: number): number {
  const date = new Date(t)
  return date.getHours() * 3_600_000 + date.getMinutes() * 60_000 + date.getSeconds() * 1_000 + date.getMilliseconds()
}

function offsetFrontmatter(lines: readonly { t: number }[]): string[] {
  const offsets = lines.map((line) => fullOffsetMs(line.t))
  return offsets.some((ms) => ms % 1000 !== 0) ? [`offset_ms: [${offsets.join(',')}]`] : []
}

/** `modesUsed: [a, b]` in order of first use, ids only (non-id characters dropped, deduplicated); absent when none. */
export function modesUsedFrontmatter(modes: readonly string[] | undefined): string[] {
  const ids = [...new Set((modes ?? []).map((id) => id.replace(/[^A-Za-z0-9_.-]/g, '')).filter(Boolean))]
  return ids.length ? [`modesUsed: [${ids.join(', ')}]`] : []
}

/** `## Marked moments`: one line per mark, local clock time then the note. Never for a summary-only meeting. */
export function marksSection(marks: readonly MeetingMark[], summaryOnly: boolean): string {
  if (summaryOnly || marks.length === 0) return ''
  const rows = marks.map((m) => {
    const time = new Date(m.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    const note = m.note.replace(/[\r\n]+/g, ' ').replace(/^#+\s*/, '').slice(0, MARK_NOTE_MAX).trim()
    return note ? `- ${time}: ${note}` : `- ${time}`
  })
  return `## Marked moments\n\n${rows.join('\n')}\n\n`
}

/** Final-save projection. The existing encrypted writer still owns the one atomic file. Its only input outside
 *  `input` is the bound transcript revision (WP03-S03), written in the same atomic write. */
export function buildMeetingSaveDocument(input: {
  meeting: SaveMeeting
  title: string
  mode: string
  started: number
  durationMin: number
  participants: string[]
  tags: string[]
  summaryOnly: boolean
  transcript: string
  /** Present only when the meeting continued on the on-device backup (LS-2); older meetings carry no such line. */
  speechRoute?: SpeechRoute
  /** Moments the owner marked during the meeting; the section is absent when there are none. */
  marks?: readonly MeetingMark[]
}): string {
  const { meeting: m, title, mode, started, durationMin, participants, tags, summaryOnly, transcript } = input
  const frontmatter = [
    '---',
    summaryOnly ? 'type: meeting-summary' : 'type: meeting-transcript',
    'source: Métis',
    `mode: "${yamlSafe(mode)}"`,
    ...modesUsedFrontmatter(m.modesUsed),
    `date: ${new Date(started).toISOString()}`,
    `title: "${yamlSafe(title)}"`,
    `participants: [${participants.join(', ')}]`,
    `duration_min: ${durationMin}`,
    ...(measuredDurationMs(m.durationMs) !== undefined ? [`duration_ms: ${measuredDurationMs(m.durationMs)}`] : []),
    ...offsetFrontmatter(summaryOnly ? [] : m.lines),
    `lines: ${summaryOnly ? 0 : m.lines.length}`,
    ...(m.recapStatus ? [`recap_status: ${m.recapStatus}`] : []),
    ...(tags.length ? [`topics: [${tags.map(yamlSafe).join(', ')}]`] : []),
    ...(summaryOnly ? ['retention: summary-only'] : []),
    ...(input.speechRoute ? [`speech_route: "${serializeSpeechRoute(input.speechRoute)}"`] : []),
    ...savedRevisionFrontmatter(started, summaryOnly),
    'status: ready-for-followup',
    '---',
    ''
  ].join('\n')
  const modelNotes = (m.lines.some((line) => line.speech) ? escapeSpeechMarkers(m.recap) : m.recap).trim()
  // No model summary: keep who said what from the voices already labeled on the lines.
  const notes = modelNotes || localSpeakerNotes(m.lines)
  return (
    frontmatter +
    `# ${title}\n\n_${new Date(started).toLocaleString()} · ${m.mode} · ${durationMin} min · Métis_\n\n` +
    (notes ? `## Notes & follow-ups\n\n${notes}\n\n` : '') +
    marksSection(input.marks ?? [], summaryOnly) +
    (summaryOnly
      ? '## Retention\n\n_Summary/action record — full transcript not retained under managed enterprise profile._\n'
      : `## Full transcript\n\n${transcript || '_No speech captured._'}\n`)
  )
}
