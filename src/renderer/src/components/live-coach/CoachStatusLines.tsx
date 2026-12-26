import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import type { CoachState } from '@shared/live-coach/engine'

/** The two honest state lines, each one short sentence. Both placements read them from here, so they always match. */
export function coachStatusFlags(
  state: CoachState,
  aiReady: boolean | null | undefined
): { noAi: boolean; micOnly: boolean } {
  return { noAi: aiReady === false, micOnly: state.status === 'on' && !state.farSideHeard }
}

const LINE = 'text-[12px] text-[color:var(--color-ink-2)]'

export function CoachStatusLines({
  state,
  aiReady
}: {
  state: CoachState
  aiReady?: boolean | null
}): JSX.Element | null {
  const { noAi, micOnly } = coachStatusFlags(state, aiReady)
  if (!noAi && !micOnly) return null
  return (
    <>
      {micOnly && (
        <p data-live-coach-mic-only className={LINE}>
          {LIVE_COACH_COPY.micOnly}
        </p>
      )}
      {noAi && (
        <p data-live-coach-no-ai className={LINE}>
          {LIVE_COACH_COPY.noAi}
        </p>
      )}
    </>
  )
}
