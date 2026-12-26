import { useEffect, useState } from 'react'
import type { CoachSourceStatus } from '@shared/live-coach/sources'

/** The connections the person can switch on for the coach. Null until main has answered; an unreadable answer is none. */
export function useCoachSourcesList(): CoachSourceStatus[] | null {
  const [sources, setSources] = useState<CoachSourceStatus[] | null>(null)
  useEffect(() => {
    let live = true
    const api = window.toto?.liveCoach
    if (!api?.sourcesList) {
      setSources([])
      return
    }
    void api.sourcesList().then(
      (rows) => {
        if (live) setSources(rows)
      },
      () => {
        if (live) setSources([])
      }
    )
    return () => {
      live = false
    }
  }, [])
  return sources
}
