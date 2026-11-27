import { LIVE_COACH_COPY } from '@shared/live-coach/copy'

/**
 * The quiet sentence in the right-edge coach window while the live switch is off.
 * It does not listen, publish, or take focus. The top bar is a different window.
 */
export function CoachQuietSlide(): JSX.Element {
  return (
    <div className="coach-from-right" data-coach-edge="right" data-coach-quiet="true" data-coach-open="true">
      <div className="coach-from-right__panel live-coach-surface" data-coach-phase="opening">
        <p data-coach-waiting className="coach-from-right__line">
          {LIVE_COACH_COPY.edgeWaiting}
        </p>
      </div>
    </div>
  )
}
