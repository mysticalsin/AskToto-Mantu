import type { TranscriptLine } from '@shared/transcript-line'

/**
 * A finished window that produced no caption retires that speaker's live draft.
 * A preview does not: the next preview, or the finished window, still replaces it.
 */
export function withoutSettledDraft(
  lines: readonly TranscriptLine[],
  speaker: TranscriptLine['speaker'],
  partial: boolean,
  committed: boolean
): TranscriptLine[] {
  if (partial || committed) return lines as TranscriptLine[]
  if (!lines.some((line) => line.provisional && line.speaker === speaker)) return lines as TranscriptLine[]
  return lines.filter((line) => !(line.provisional && line.speaker === speaker))
}

/** Draft captions never outlive the meeting. The saved transcript already ignores them. */
export function withoutProvisionalCaptions(lines: readonly TranscriptLine[]): TranscriptLine[] {
  if (!lines.some((line) => line.provisional)) return lines as TranscriptLine[]
  return lines.filter((line) => !line.provisional)
}
