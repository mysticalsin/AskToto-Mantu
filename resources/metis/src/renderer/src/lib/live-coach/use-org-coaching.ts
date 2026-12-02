import { useEffect, useState } from 'react'

/** The organisation's policy can change while the app stays open, so it is read again now and then. */
const REREAD_MS = 10 * 60_000

/**
 * Whether the organisation has turned coaching off. Main answers (the overlay cannot read the governance status
 * itself). False until main says otherwise and when the answer cannot be read, so the local coach stays available.
 * `active` false (the coach is switched off) asks nothing at all.
 */
export function useOrgCoachingOff(active = true): boolean {
  const [off, setOff] = useState(false)
  useEffect(() => {
    if (!active) return
    let alive = true
    const read = (): void => {
      try {
        void window.toto.liveCoach
          .orgCoachingOff()
          .then((value) => {
            if (alive) setOff(value)
          })
          .catch(() => {})
      } catch {
        // No bridge in this window: the coach stays available.
      }
    }
    read()
    const timer = setInterval(read, REREAD_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [active])
  return off
}
