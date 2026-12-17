import type { TranscriptLine } from '@shared/ipc'

/** A pause longer than this between two lines of one speaker starts a new paragraph. */
export const PARAGRAPH_GAP_MS = 8_000
/** A paragraph never grows past this many characters of joined text. */
export const PARAGRAPH_MAX_CHARS = 360

export interface TranscriptParagraph {
  /** `${firstLine.t}-${absoluteIndexOfFirstLine}`; unchanged when later lines are appended. */
  key: string
  speaker: TranscriptLine['speaker']
  /** Committed (non-provisional) lines, in order. */
  lines: TranscriptLine[]
  /** A trailing provisional line: partial text or the "…" placeholder. */
  pending: TranscriptLine | null
}

/**
 * Display-only grouping: one paragraph per speaker turn. The saved transcript and the `lines` state are never
 * changed. `startIndex` is the absolute index of `lines[0]` so keys survive a sliding render window.
 */
export function groupTranscriptParagraphs(lines: readonly TranscriptLine[], startIndex = 0): TranscriptParagraph[] {
  const out: TranscriptParagraph[] = []
  let joinedLength = 0
  lines.forEach((line, i) => {
    const last = out[out.length - 1]
    const sameVoice = last !== undefined && last.speaker === line.speaker && last.lines[0]?.name === line.name
    if (line.provisional) {
      if (last && sameVoice && !last.pending) {
        last.pending = line
      } else {
        out.push({ key: `${line.t}-${startIndex + i}`, speaker: line.speaker, lines: [], pending: line })
      }
      return
    }
    const lastCommitted = last?.lines[last.lines.length - 1]
    if (
      last &&
      lastCommitted &&
      sameVoice &&
      !last.pending &&
      line.t - lastCommitted.t <= PARAGRAPH_GAP_MS &&
      joinedLength + 1 + line.text.length <= PARAGRAPH_MAX_CHARS
    ) {
      last.lines.push(line)
      joinedLength += 1 + line.text.length
      return
    }
    out.push({ key: `${line.t}-${startIndex + i}`, speaker: line.speaker, lines: [line], pending: null })
    joinedLength = line.text.length
  })
  return out
}
