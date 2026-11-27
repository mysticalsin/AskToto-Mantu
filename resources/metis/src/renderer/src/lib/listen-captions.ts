import type { TranscriptLine } from '@shared/transcript-line'

/**
 * A later preview often ends on a cut word. The first preview is shown whole.
 * Once a draft is already on screen, the newest word waits for the finished line.
 */
export function withoutUnstablePartialTail(text: string, hadDraft: boolean): string {
  if (!hadDraft) return text
  const words = text.trim().split(/\s+/).filter((word) => word.length > 0)
  if (words.length < 2) return text.trim()
  return words.slice(0, -1).join(' ')
}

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
