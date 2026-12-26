import { useState } from 'react'
import { Check } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { coachSettingsPatch, type CoachChoice } from '../lib/onboarding-flow'

/**
 * One short screen that introduces the Métis Coach. The coach stays off unless the person picks
 * "Turn on now"; turning it on only flips the switch, and consent is still asked later, before any
 * recording is coached. It can show customer context from earlier meetings in the owner's notes.
 * Connected references and company news appear only for sources the person switches on. Both choices share one
 * button style: the chosen one is marked by a check, with the same room reserved on the other, so
 * neither looks pre-selected or primary. Next is the same Continue as other scenes.
 */
export const COACH_SCENE_TITLE = 'Your coach, on the right edge'
export const COACH_SCENE_LINES: readonly [string, string] = [
  'It is off until you turn it on, and it only listens to your device’s meeting audio after you consent.',
  'It can show who the customer is and what came up in earlier meetings, from your notes. ' +
    'Connected references and company news appear only when you switch those sources on.'
]

const CHOICE_CLASS =
  'no-drag focus-ring inline-flex items-center gap-1.5 rounded-full border px-4 py-2 text-[12px] font-semibold transition-colors ' +
  'border-white/10 bg-white/[0.04] text-[color:var(--color-ink-2)] hover:bg-white/[0.08]'

/** The chosen mark. Always rendered so both buttons keep one size; only the chosen one shows it. */
function ChoiceCheck({ chosen }: { chosen: boolean }): JSX.Element {
  return <Check size={12} strokeWidth={2.4} aria-hidden="true" className={chosen ? '' : 'opacity-0'} />
}

/** A small picture of the right-edge panel: a handle flush with the edge and the open panel beside it. */
function RightEdgePreview(): JSX.Element {
  return (
    <div
      data-testid="coach-edge-preview"
      aria-hidden="true"
      className="relative h-[116px] w-full max-w-[360px] overflow-hidden rounded-[12px] border border-white/10 bg-white/[0.03]"
    >
      <div className="absolute inset-y-3 right-0 flex items-center gap-1.5">
        <div className="flex w-[156px] flex-col gap-1.5 rounded-l-[10px] border border-r-0 border-white/10 bg-white/[0.06] p-2.5">
          <span className="h-1.5 w-12 rounded-full bg-[var(--color-accent)]/70" />
          <span className="h-1.5 w-full rounded-full bg-white/20" />
          <span className="h-1.5 w-4/5 rounded-full bg-white/15" />
          <span className="h-1.5 w-3/5 rounded-full bg-white/10" />
        </div>
        <div className="h-[72px] w-[6px] rounded-l-full bg-[var(--color-accent)]/60" />
      </div>
    </div>
  )
}

export function OnboardingCoachScene({
  patch,
  onContinue
}: {
  patch?: (p: Partial<PublicSettings>) => Promise<PublicSettings>
  onContinue: () => void
}): JSX.Element {
  const [choice, setChoice] = useState<CoachChoice>('later')
  return (
    <div key="coach" data-scene="coach" className="scene-enter onboard-coach flex flex-col items-center gap-5">
      <div className="flex flex-col items-center gap-1.5">
        <h2 className="m-0 text-[18px] font-semibold text-[color:var(--color-ink)]">{COACH_SCENE_TITLE}</h2>
        {COACH_SCENE_LINES.map((line) => (
          <p key={line} className="m-0 max-w-[400px] text-[13px] leading-snug text-[color:var(--color-ink-2)]">
            {line}
          </p>
        ))}
      </div>
      <RightEdgePreview />
      <div role="group" aria-label="Métis Coach" className="flex items-center gap-2">
        <button
          type="button"
          aria-pressed={choice === 'later'}
          data-chosen={choice === 'later'}
          onClick={() => setChoice('later')}
          className={'onboard-coach-choice ' + CHOICE_CLASS}
        >
          <ChoiceCheck chosen={choice === 'later'} />
          Turn on later
        </button>
        <button
          type="button"
          aria-pressed={choice === 'now'}
          data-chosen={choice === 'now'}
          onClick={() => setChoice('now')}
          className={'onboard-coach-choice ' + CHOICE_CLASS}
        >
          <ChoiceCheck chosen={choice === 'now'} />
          Turn on now
        </button>
      </div>
      <button type="button" onClick={() => {
          const coachPatch = coachSettingsPatch(choice)
          if (coachPatch) void patch?.(coachPatch).catch(() => undefined)
          onContinue()
        }} className="onboard-cta no-drag focus-ring">
        Continue
      </button>
    </div>
  )
}
