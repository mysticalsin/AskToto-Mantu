import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { TranscriptLine } from '@shared/transcript-line'
import { applySpeakerRelabel, applySpeakerRename } from './listen-speaker-lines'
import { labelCommittedLine } from './meeting-journal-seam'
import { liveSpeakerLines } from './speaker-rename-bridge'

/**
 * Lets the speaker chip rename voices in the live transcript: lines named `from` take the new name here and in main's
 * ledger, so the saved meeting carries it. Registers for as long as the transcript hook is mounted.
 */
export function useSpeakerRenames(
  linesRef: MutableRefObject<TranscriptLine[]>,
  setLines: Dispatch<SetStateAction<TranscriptLine[]>>,
  startedAtRef: MutableRefObject<number | undefined>
): void {
  useEffect(
    () =>
      liveSpeakerLines.register({
        startedAt: () => startedAtRef.current,
        rename: (from, to) => {
          const before = linesRef.current
          const next = applySpeakerRename(before, from, to)
          if (next === before) return
          next.forEach((line, i) => line !== before[i] && labelCommittedLine(startedAtRef.current, line))
          linesRef.current = next
          setLines(next)
        },
        relabel: (relabel) => {
          const before = linesRef.current
          const next = applySpeakerRelabel(before, relabel)
          if (next === before) return
          next.forEach((line, i) => line !== before[i] && labelCommittedLine(startedAtRef.current, line))
          linesRef.current = next
          setLines(next)
        }
      }),
    [linesRef, setLines, startedAtRef]
  )
}
