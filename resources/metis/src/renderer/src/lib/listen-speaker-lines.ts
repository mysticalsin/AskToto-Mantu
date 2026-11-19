/** Pure line-array transforms behind the live transcript's speaker labels (extracted from listen.ts). */
import type { SpeakerFeedLabel } from '@shared/speaker-label-wire'
import type { TranscriptLine } from '@shared/transcript-line'

export type { SpeakerFeedLabel }

/** Seam: labels nothing yet. */
export function attachSpeakerLabel<T extends TranscriptLine>(
  lines: readonly T[],
  _t: number,
  _label: SpeakerFeedLabel
): { lines: T[]; index: number } {
  return { lines: lines as T[], index: -1 }
}

/** Seam: relabels nothing yet. */
export function applySpeakerRelabel<T extends TranscriptLine>(
  lines: readonly T[],
  _relabel: Record<string, string>
): T[] {
  return lines as T[]
}

/** Seam: drops nothing yet. */
export function withoutLineAt<T extends TranscriptLine>(lines: readonly T[], _t: number): T[] {
  return lines as T[]
}
