import { LIVE_COACH_COPY } from '@shared/live-coach/copy'

export interface CoachConsentGateProps {
  onAccept(): void
  onRefuse(): void
}

/** One class string for both buttons: Accept and Refuse look the same, and neither is the primary action. */
export const GATE_BUTTON =
  'no-drag cl-focus inline-flex min-w-24 items-center justify-center rounded-full ' +
  'bg-white/10 px-4 py-1.5 text-[13px] font-medium text-[color:var(--color-ink)] hover:bg-white/15'

/** The question asked once per meeting. While it shows, the coach shows nothing else and does nothing. */
export function CoachConsentGate({ onAccept, onRefuse }: CoachConsentGateProps): JSX.Element {
  const copy = LIVE_COACH_COPY.consent
  return (
    <section
      aria-label={LIVE_COACH_COPY.settings.title}
      className="live-coach-surface no-drag flex w-full flex-col gap-2"
    >
      <p className="text-[13px] text-[color:var(--color-ink)]">{copy.text}</p>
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
