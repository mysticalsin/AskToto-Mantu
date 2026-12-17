import type { TranscriptLine } from '@shared/ipc'

/** A pause longer than this between two lines of one speaker starts a new paragraph. */
export const PARAGRAPH_GAP_MS = 8_000
/** A paragraph never grows past this many characters of joined text. */
export const PARAGRAPH_MAX_CHARS = 360

export interface TranscriptParagraph {
  /**
   * Committed paragraph: `c-${firstLine.t}` (a committed `t` is unique and never changes, so the key survives
   * appends and the front of `lines` being trimmed). Pending-only paragraph: `p-${speaker}-${name}`, so a
   * partial updating does not remount its bubble.
   */
  key: string
  speaker: TranscriptLine['speaker']
  /** The first name any line (or the pending line) carries; a late-attached name shows up here later. */
  name: string | undefined
  /** Committed (non-provisional) lines, in order. */
  lines: TranscriptLine[]
  /** A trailing provisional line: partial text or the "…" placeholder. */
  pending: TranscriptLine | null
}

/** Names are compatible when either is unknown (a name attaches to a line after it commits). */
const compatible = (a: string | undefined, b: string | undefined): boolean =>
  a === undefined || b === undefined || a === b

/**
 * Display-only grouping: one paragraph per speaker turn. The saved transcript and the `lines` state are never
 * changed. Committed lines group first, in array order. Each provisional line then attaches to the last
 * committed paragraph when it is the same voice and has no pending yet, else it stands alone, so partials
 * always render after committed text even when the pipeline keeps them at the end of `lines`.
 */
export function groupTranscriptParagraphs(lines: readonly TranscriptLine[]): TranscriptParagraph[] {
  const out: TranscriptParagraph[] = []
  let joinedLength = 0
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
      joinedLength + 1 + line.text.length <= PARAGRAPH_MAX_CHARS
    ) {
      last.lines.push(line)
      last.name ??= line.name
      joinedLength += 1 + line.text.length
    } else {
      out.push({ key: `c-${line.t}`, speaker: line.speaker, name: line.name, lines: [line], pending: null })
      joinedLength = line.text.length
    }
  }
  const tail = out[out.length - 1]
  const used = new Set<string>()
  for (const line of lines) {
    if (!line.provisional) continue
    if (tail && !tail.pending && tail.speaker === line.speaker && compatible(tail.name, line.name)) {
      tail.pending = line
      tail.name ??= line.name
      continue
    }
    const base = `p-${line.speaker}-${line.name ?? ''}`
    let key = base
    for (let n = 2; used.has(key); n++) key = `${base}-${n}`
    used.add(key)
    out.push({ key, speaker: line.speaker, name: line.name, lines: [], pending: line })
  }
  return out
}
