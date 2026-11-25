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

/** Setup asks for the operator's own name. Local-mic lines are attributed to whatever is typed here. */
export function OnboardingOperatorName({
  name,
  onName
}: {
  name: string
  onName: (name: string) => void
}): JSX.Element {
  const id = useId()
  return (
    <label htmlFor={id} className="flex w-full max-w-[420px] flex-col items-start gap-2 text-left">
      <span className="text-[16px] font-semibold text-[color:var(--color-ink)]">Your name</span>
      <input
        id={id}
        value={name}
        onChange={(event) => onName(event.target.value)}
        placeholder="Type your name"
        autoComplete="name"
        required
        className="no-drag focus-ring w-full rounded-xl border-2 border-[color:var(--color-ink-3)] bg-white/[0.06] px-4 py-3 text-[18px] text-[color:var(--color-ink)]"
      />
      <span className="text-[12px] text-[color:var(--color-ink-3)]">
        Your lines in meeting transcripts are labelled with it.
      </span>
    </label>
  )
}
