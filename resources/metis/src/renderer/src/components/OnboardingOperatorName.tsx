import { useId } from 'react'
import { MetisMark } from './MetisMark'

/** Fixed spark positions for the Ready ceremony (see ONBOARDING-FLOW.md "Component notes"). */
const READY_SPARKS: ReadonlyArray<{ x: number; y: number; delay: number }> = [
  { x: 34, y: -10, delay: 60 },
  { x: -30, y: -22, delay: 140 },
  { x: 22, y: 30, delay: 100 },
  { x: -34, y: 14, delay: 200 },
  { x: 4, y: -38, delay: 40 },
  { x: -8, y: 36, delay: 160 }
]

export function OnboardingReadyMark(): JSX.Element {
  return (
    <div className="ready-mark-wrap" aria-hidden="true">
      {READY_SPARKS.map((s, i) => (
        <span
          key={i}
          className="ready-spark"
          style={{ left: `calc(50% + ${s.x}px)`, top: `calc(50% + ${s.y}px)`, animationDelay: `${s.delay}ms` }}
        />
      ))}
      <MetisMark size={96} />
    </div>
  )
}

/**
 * The name Métis, kept to the mythology. No invented attributes.
 * English only: this screen is not localised.
 */
export const METIS_NAME_DEFINITION =
  'Métis, in Greek mythology, a Titaness of wisdom and deep counsel, an Oceanid, ' +
  'daughter of Oceanus and Tethys. Her name means \'wise counsel\' or \'cunning intelligence\'. ' +
  'She was Zeus\'s first wife and the mother of Athena.'

/** Setup asks for the operator's own name. Local-mic lines are attributed to whatever is typed here. */
export function OnboardingOperatorName({
  name,
  onName,
  showDefinition = false
}: {
  name: string
  onName: (name: string) => void
  /** Personalize only. Later scenes keep the field without repeating the mythology. */
  showDefinition?: boolean
}): JSX.Element {
  const id = useId()
  return (
    <div className="flex w-full max-w-[420px] flex-col items-start gap-2 text-left">
      <label htmlFor={id} className="flex w-full flex-col items-start gap-2 text-left">
        <span className="text-[15px] font-semibold text-[color:var(--color-ink)]">Your name</span>
        <input
          id={id}
          value={name}
          onChange={(event) => onName(event.target.value)}
          placeholder="Type your name"
          autoComplete="name"
          required
          className={
            'no-drag focus-ring w-full rounded-xl border-2 border-[color:var(--color-ink-3)] ' +
            'bg-transparent px-4 py-3 text-[18px] text-[color:var(--color-ink)]'
          }
        />
        <span className="text-[12px] text-[color:var(--color-ink-3)]">
          Your lines in meeting transcripts are labelled with it.
        </span>
      </label>
      {showDefinition ? (
        <p className="m-0 text-[13px] font-medium leading-snug text-[color:var(--color-ink)]">
          {METIS_NAME_DEFINITION}
        </p>
      ) : null}
    </div>
  )
}
