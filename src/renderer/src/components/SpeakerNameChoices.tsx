import { useMemo, useRef } from 'react'
import type { TranscriptLine } from '@shared/ipc'
import { acceptSpeakerCorrection, isAnonymousSpeakerName, speakerChoices } from '@shared/speaker-screen-names'
import { requestSpeakerCorrection } from '../lib/speaker-voice-memory'

/** Deduplicated non-anonymous person names from transcript lines plus optional meeting attendees. */
export function uniqueSpeakerChoiceLabels(
  lines: readonly Pick<TranscriptLine, 'name'>[],
  extraNames: readonly string[] = []
): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (raw: string | undefined): void => {
    const name = raw?.trim()
    if (!name || isAnonymousSpeakerName(name)) return
    const key = name.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(name)
  }
  for (const line of lines) push(line.name)
  for (const name of extraNames) push(name)
  return out
}

/**
 * Reference-stable list of unique person names for transcript rows. Preserves the previous array
 * reference when new lines arrive from existing or anonymous speakers so React.memo rows do not
 * re-render on every incoming line.
 */
export function useStableSpeakerChoices(
  lines: readonly Pick<TranscriptLine, 'name'>[],
  extraNames?: readonly string[]
): readonly string[] {
  const prevRef = useRef<readonly string[]>([])
  return useMemo(() => {
    const next = uniqueSpeakerChoiceLabels(lines, extraNames)
    const prev = prevRef.current
    if (prev.length === next.length && prev.every((item, idx) => item === next[idx])) {
      return prev
    }
    prevRef.current = next
    return next
  }, [lines, extraNames])
}

/**
 * Other real names already on this transcript. One click renames the voice. A saved meeting asks first when the name
 * belongs to another voice (review/SpeakerLabel).
 */
export function SpeakerNameChoices({
  labels,
  current,
  onChoose
}: {
  labels: readonly string[]
  current: string
  /** A saved meeting renames in its file; without this the click renames the live voice. */
  onChoose?: (name: string) => void
}): JSX.Element | null {
  // A live press must change something: a name the rename would refuse is not offered.
  const choices = speakerChoices(labels, current).filter((name) => onChoose || acceptSpeakerCorrection(name))
  if (choices.length === 0) return null
  return (
    <span className="ml-1 inline-flex gap-1">
      {choices.map((choice) => (
        <button
          key={choice}
          type="button"
          className="focus-ring rounded-full bg-white/[0.06] px-1.5 text-[11px] font-semibold"
          aria-label={`Name this voice ${choice}`}
          onClick={() => {
            if (onChoose) onChoose(choice)
            else requestSpeakerCorrection(current, choice)
          }}
        >
          {choice}
        </button>
      ))}
    </span>
  )
}
