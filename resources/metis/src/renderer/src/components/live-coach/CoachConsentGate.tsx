import { LIVE_COACH_COPY } from '@shared/live-coach/copy'

export interface CoachConsentGateProps {
  onAccept(): void
  onRefuse(): void
}

export function CoachConsentGate({ onAccept, onRefuse }: CoachConsentGateProps): JSX.Element {
  const copy = LIVE_COACH_COPY.consent
  return (
    <section aria-label={LIVE_COACH_COPY.settings.title}>
      <p>{copy.text}</p>
      <button type="button" onClick={onAccept} className="no-drag">
        {copy.accept}
      </button>
      <button type="button" onClick={onRefuse}>
        {copy.refuse}
      </button>
    </section>
  )
}
