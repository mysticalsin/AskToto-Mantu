import { speakerChoices } from '@shared/speaker-screen-names'
import { requestSpeakerCorrection } from '../lib/speaker-voice-memory'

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
