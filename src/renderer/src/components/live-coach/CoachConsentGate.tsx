import { LIVE_COACH_COPY, coachText } from '@shared/live-coach/copy'

export interface CoachConsentGateProps {
  onAccept(): void
  onRefuse(): void
  /** The optional goal, sent when the field is left so a press on Accept already holds it. */
  onGoal?(goal: string): void
}

/** One class string for both buttons: Accept and Refuse look the same, and neither is the primary action. */
export const GATE_BUTTON =
  'no-drag cl-focus inline-flex min-w-24 items-center justify-center rounded-full ' +
  'bg-white/10 px-4 py-1.5 text-[13px] font-medium text-[color:var(--color-ink)] hover:bg-white/15'

/** The question asked once per meeting. While it shows, the coach shows nothing else and does nothing. */
export function CoachConsentGate({ onAccept, onRefuse, onGoal }: CoachConsentGateProps): JSX.Element {
  // Nothing has been said yet, so the question follows the system language.
  const french = typeof navigator !== 'undefined' && navigator.language?.startsWith('fr') === true
  const copy = coachText(french ? 'fr' : 'en').consent
  return (
    <section
      aria-label={LIVE_COACH_COPY.settings.title}
      lang={french ? 'fr' : 'en'}
      className="live-coach-surface no-drag flex w-full flex-col gap-2"
    >
      <p className="text-[13px] text-[color:var(--color-ink)]">{copy.text}</p>
      <label className="flex flex-col gap-1 text-[11px] text-[color:var(--color-ink-2)]">
        {copy.goal}
        <input
          type="text"
          maxLength={160}
          onBlur={(e) => onGoal?.(e.currentTarget.value)}
          className="no-drag cl-focus rounded-[8px] border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-2 py-1.5 text-[13px] text-[color:var(--color-ink)]"
        />
      </label>
      <div className="flex gap-2">
        <button type="button" onClick={onAccept} className={GATE_BUTTON}>
          {copy.accept}
        </button>
        <button type="button" onClick={onRefuse} className={GATE_BUTTON}>
          {copy.refuse}
        </button>
      </div>
    </section>
  )
}
