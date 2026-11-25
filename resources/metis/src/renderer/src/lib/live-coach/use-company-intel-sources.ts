import { useEffect, useState } from 'react'
import type { IntelSourceStatus } from '@shared/live-coach/company-intel'

/** The company intel sources and their tiers. Null until main has answered; an unreadable answer is none. */
export function useCompanyIntelSources(): IntelSourceStatus[] | null {
  const [sources, setSources] = useState<IntelSourceStatus[] | null>(null)
  useEffect(() => {
    let live = true
    const api = window.toto?.liveCoach
    if (!api?.intelSources) {
      setSources([])
      return
    }
    void api.intelSources().then(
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
