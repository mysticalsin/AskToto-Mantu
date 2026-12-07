import { useEffect, useState } from 'react'
import type { CoachMeetingContext } from '@shared/live-coach/meeting-context'

/** How often the open coach asks again. A late read and the next meeting both land inside this window. */
const POLL_MS = 2_000

/**
 * Asks main for the meeting's account context after paint, then again while the coach stays open.
 * Listen does not await the ask: the panel renders immediately and replaces the strip when an answer arrives.
 */
export function useCoachContext(active: boolean): CoachMeetingContext | null {
  const [value, setValue] = useState<CoachMeetingContext | null>(null)
  useEffect(() => {
    if (!active) {
      setValue(null)
      return undefined
    }
    const ask = window.toto?.liveCoach?.contextGet
    if (!ask) return undefined
    let live = true
    let ticket = 0
    const pull = (): void => {
      const mine = ++ticket
      void ask().then(
        (next) => {
          if (live && mine === ticket) setValue(next)
        },
        () => {
          if (live && mine === ticket) setValue({ kind: 'unavailable' })
        }
      )
    }
    pull()
    const timer = setInterval(pull, POLL_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [active])
  return value
}
