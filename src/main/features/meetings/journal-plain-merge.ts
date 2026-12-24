import type { TranscriptLine } from '@shared/transcript-line'
import type { JournalRecord } from './journal-reader'
import { formatTranscript, oneLineText } from './transcript-format'

/**
 * Merging on-device journal records into a PLAIN draft (CAP-06): an on-device-only meeting's autosave has no speech
 * frame, so it is exactly `formatTranscript(lines)` under `## Transcript so far`. Its last line is matched to a journal
 * record by clock and text (the label is ignored: names can be filled in later), and the records after that anchor are
 * appended. If nothing matches, or a cloud record would land in a plain draft, the draft is left alone: this never
 * duplicates a line and never drops one.
 */

const HEADING = '## Transcript so far'

export type PlainTailPlan =
  | {
      status: 'merge'
      /** The draft text with the tail appended; frontmatter summary fields are not yet refreshed. */
      text: string
      /** Every journal line in revision order, for the summary fields. */
      lines: TranscriptLine[]
      added: number
    }
  | { status: 'nothing-to-add' }
  | { status: 'unmergeable' }

/** The `HH:MM:SS` clock of a line, as `formatTranscript` renders it. */
function clockOf(line: TranscriptLine): string | null {
  const match = /^\*\*\[([^\]\n]+)\] /.exec(formatTranscript([line]))
  return match ? match[1] : null
}

/** True when the transcript's last line shows `clock` and ends with exactly `text`. */
function endsWithLine(transcript: string, clock: string, text: string): boolean {
  const suffix = `:** ${text}`
  if (!transcript.endsWith(suffix)) return false
  const head = transcript.slice(0, transcript.length - suffix.length)
  const start = head.lastIndexOf('**[')
  if (start < 0 || (start !== 0 && head.slice(start - 2, start) !== '\n\n')) return false
  return head.startsWith(`**[${clock}] `, start)
}

export function planPlainTail(draftText: string, records: readonly JournalRecord[]): PlainTailPlan {
  const heading = draftText.indexOf(`\n${HEADING}\n`)
  if (heading < 0 || draftText.indexOf(`\n${HEADING}\n`, heading + 1) >= 0) return { status: 'unmergeable' }
  const transcript = draftText.slice(heading + HEADING.length + 2).trim()
  if (!transcript) return { status: 'unmergeable' }
  const ordered = [...records].sort((a, b) => a.revision - b.revision)
  let anchor = -1
  for (let i = ordered.length - 1; i >= 0; i--) {
    const record = ordered[i]
    if (record.line.speech) continue // only on-device records can anchor a plain draft
    const clock = clockOf(record.line)
    // A draft written before line breaks were removed still ends with the text as it was heard.
    const { text } = record.line
    if (clock && (endsWithLine(transcript, clock, text) || endsWithLine(transcript, clock, oneLineText(text)))) {
      anchor = i
      break
    }
  }
  if (anchor < 0) return { status: 'unmergeable' }
  const tail = ordered.slice(anchor + 1)
  if (tail.length === 0) return { status: 'nothing-to-add' }
  if (tail.some((record) => record.line.speech || record.identityKey?.startsWith('cloud:'))) {
    return { status: 'unmergeable' }
  }
  const anchorLine = ordered[anchor].line
  const prefix = formatTranscript([anchorLine])
  const combined = formatTranscript([anchorLine, ...tail.map((record) => record.line)])
  if (!combined.startsWith(`${prefix}\n\n`)) return { status: 'unmergeable' }
  const appended = combined.slice(prefix.length + 2)
  return {
    status: 'merge',
    text: `${draftText.trimEnd()}\n\n${appended}\n`,
    lines: ordered.map((record) => record.line),
    added: tail.length
  }
}
