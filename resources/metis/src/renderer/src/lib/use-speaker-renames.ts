import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { TranscriptLine } from '@shared/transcript-line'

/**
 * Lets the speaker chip rename voices in the live transcript. Seam: registers nothing yet.
 */
export function useSpeakerRenames(
  _linesRef: MutableRefObject<TranscriptLine[]>,
  _setLines: Dispatch<SetStateAction<TranscriptLine[]>>,
  _startedAtRef: MutableRefObject<number | undefined>
): void {}
