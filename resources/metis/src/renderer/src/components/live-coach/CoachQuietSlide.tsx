import { useEffect, useState } from 'react'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'

/** Tall enough for the quiet card without covering the resting bar. */
const MIN_ROOM_PX = 480

/** A missing height (tests, no window) still draws the card. A short bar does not. */
export function coachQuietHasRoom(height: number | undefined): boolean {
  return typeof height !== 'number' || height >= MIN_ROOM_PX
}

/**
 * The quiet right-edge card while the live coach switch is off.
 * It does not open the coach window, listen, or take focus.
 */
export function CoachQuietSlide(): JSX.Element | null {
  const [room, setRoom] = useState(() =>
    coachQuietHasRoom(typeof window === 'undefined' ? undefined : window.innerHeight)
  )
  useEffect(() => {
    if (typeof window === 'undefined') return
    const apply = (): void => setRoom(coachQuietHasRoom(window.innerHeight))
    apply()
    window.addEventListener('resize', apply)
    return () => window.removeEventListener('resize', apply)
  }, [])
  if (!room) return null
  return (
    <div className="coach-from-right" data-coach-edge="right" data-coach-quiet="true">
      <div className="coach-from-right__panel live-coach-surface" data-coach-phase="opening">
        <p data-coach-waiting className="coach-from-right__line">
          {LIVE_COACH_COPY.edgeWaiting}
        </p>
      </div>
    </div>
  )
}
