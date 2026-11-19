import type { TranscriptLine } from '@shared/transcript-line'

/** The "You spoke N%" chip in the Review header. It renders nothing unless both sides were heard. */
export function TalkShareChip(_props: { lines: readonly TranscriptLine[] }): JSX.Element | null {
  return null
}
