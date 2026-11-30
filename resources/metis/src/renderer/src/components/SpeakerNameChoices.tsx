import { useMemo, useRef } from 'react'
import type { TranscriptLine } from '@shared/ipc'
import { isAnonymousSpeakerName, speakerChoices } from '@shared/speaker-screen-names'
import { requestSpeakerCorrection } from '../lib/speaker-voice-memory'

/** Deduplicated non-anonymous person names from transcript lines in appearance order. */
export function uniqueSpeakerChoiceLabels(lines: readonly Pick<TranscriptLine, 'name'>[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const line of lines) {
    const name = line.name?.trim()
    if (!name || isAnonymousSpeakerName(name)) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(name)
  }
  return out
}

/**
 * Reference-stable list of unique person names for transcript rows. Preserves the previous array
 * reference when new lines arrive from existing or anonymous speakers so React.memo rows do not
 * re-render on every incoming line.
 */
export function useStableSpeakerChoices(lines: readonly Pick<TranscriptLine, 'name'>[]): readonly string[] {
  const prevRef = useRef<readonly string[]>([])
  return useMemo(() => {
    const next = uniqueSpeakerChoiceLabels(lines)
    const prev = prevRef.current
    if (prev.length === next.length && prev.every((item, idx) => item === next[idx])) {
      return prev
    }
    prevRef.current = next
    return next
  }, [lines])
}

/** Other real names already on this transcript. One click renames the voice. */
export function SpeakerNameChoices({
  labels,
  current
}: {
  labels: readonly string[]
  current: string
}): JSX.Element | null {
  const choices = speakerChoices(labels, current)
  if (choices.length === 0) return null
  return (
    <span className="ml-1 inline-flex gap-1">
      {choices.map((choice) => (
        <button
          key={choice}
          type="button"
          className="focus-ring text-[11px] font-semibold"
          aria-label={`Name this voice ${choice}`}
          onClick={() => {
            requestSpeakerCorrection(current, choice)
          }}
        >
          {choice}
        </button>
      ))}
    </span>
  )
}
