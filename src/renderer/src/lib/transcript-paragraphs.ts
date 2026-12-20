import type { TranscriptLine } from '@shared/ipc'

/** A pause longer than this between two lines of one speaker starts a new paragraph. */
export const PARAGRAPH_GAP_MS = 8_000
/** A paragraph never grows past this many characters of joined text. */
export const PARAGRAPH_MAX_CHARS = 360

export interface TranscriptParagraph {
  /**
   * Committed paragraph: `c-${firstLine.t}` (a committed `t` is unique and never changes, so the key survives
   * appends). Pending-only paragraph: `p-${speaker}`. A partial update commits a new provisional line with a
   * new `t`, so a pending key never uses `t`; keying by speaker keeps the bubble mounted while it updates.
   * When the pipeline trims the front of `lines` at its cap, only the top same-speaker run can re-chunk, so
   * only that one paragraph can change key; every later key is unchanged.
   */
  key: string
  speaker: TranscriptLine['speaker']
  /** The first name any committed line carries; a late-attached name shows up here later. Never taken from pending. */
  name: string | undefined
  /** Committed (non-provisional) lines, in order. */
  lines: TranscriptLine[]
  /** A trailing provisional line: partial text or the "…" placeholder. */
  pending: TranscriptLine | null
}

/** Names are compatible when either is unknown (a name attaches to a line after it commits). */
const compatible = (a: string | undefined, b: string | undefined): boolean =>
  a === undefined || b === undefined || a === b

const joinedLength = (lines: readonly TranscriptLine[]): number =>
  lines.reduce((sum, line, i) => sum + line.text.length + (i > 0 ? 1 : 0), 0)

/**
 * Display-only grouping: one paragraph per speaker turn. The saved transcript and the `lines` state are never
 * changed. Committed lines group first, in array order. Then each speaker's latest provisional line (in array
 * order) attaches to the last committed paragraph under the same rules as a committed line (same voice, gap
 * and length limits), else it stands alone. Partials therefore always render after committed text even when
 * the pipeline keeps them at the end of `lines`.
 */
export function groupTranscriptParagraphs(lines: readonly TranscriptLine[]): TranscriptParagraph[] {
  const out: TranscriptParagraph[] = []
  let length = 0
  for (const line of lines) {
    if (line.provisional) continue
    const last = out[out.length - 1]
    const lastCommitted = last?.lines[last.lines.length - 1]
    if (
      last &&
      lastCommitted &&
      last.speaker === line.speaker &&
      compatible(last.name, line.name) &&
      line.t - lastCommitted.t <= PARAGRAPH_GAP_MS &&
      length + 1 + line.text.length <= PARAGRAPH_MAX_CHARS
    ) {
      last.lines.push(line)
      last.name ??= line.name
      length += 1 + line.text.length
    } else {
      out.push({ key: `c-${line.t}`, speaker: line.speaker, name: line.name, lines: [line], pending: null })
      length = line.text.length
    }
  }
  // One provisional line per speaker: a real partial beats the "…" placeholder (it can arrive after a live partial), then larger t wins.
  const isPlaceholder = (l: TranscriptLine) => l.text === '…'
  const latest = new Map<TranscriptLine['speaker'], TranscriptLine>()
  for (const line of lines) {
    if (!line.provisional) continue
    const cur = latest.get(line.speaker)
    if (cur && (isPlaceholder(line) !== isPlaceholder(cur) ? isPlaceholder(line) : line.t < cur.t)) continue
    latest.delete(line.speaker)
    latest.set(line.speaker, line)
  }
  const tail = out[out.length - 1]
  const tailCommitted = tail?.lines[tail.lines.length - 1]
  for (const line of latest.values()) {
    if (
      tail &&
      tailCommitted &&
      !tail.pending &&
      tail.speaker === line.speaker &&
      compatible(tail.name, line.name) &&
      line.t - tailCommitted.t <= PARAGRAPH_GAP_MS &&
      joinedLength(tail.lines) + 1 + line.text.length <= PARAGRAPH_MAX_CHARS
    ) {
      tail.pending = line
    } else {
      out.push({ key: `p-${line.speaker}`, speaker: line.speaker, name: undefined, lines: [], pending: line })
    }
  }
  return out
}
