import { useCallback, useEffect, useRef, useState } from 'react'
import type { BriefResult } from '@shared/live-coach/brief'
import type { IntelBrief } from '@shared/live-coach/company-intel'

export interface CoachBriefApi {
  /** The card is open. It opens on a click, or when main says the next meeting is ten minutes away. */
  shown: boolean
  /** `null` until main answered. */
  result: BriefResult | null
  /** Cited company intel for the next meeting, from sources the person switched on. Null when none. */
  intel?: IntelBrief | null
  loading: boolean
  open(): void
  close(): void
  refresh(): void
}

const UNAVAILABLE: BriefResult = { kind: 'unavailable' }

/**
 * The pre-call brief for the next meeting. Nothing is asked for until the card opens, and every answer comes from
 * main, which builds it from the owner's own notes. A page without the bridge shows the unavailable text.
 */
export function useCoachBrief(): CoachBriefApi {
  const [shown, setShown] = useState(false)
  const [result, setResult] = useState<BriefResult | null>(null)
  const [intel, setIntel] = useState<IntelBrief | null>(null)
  const [loading, setLoading] = useState(false)
  const latest = useRef(0)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const load = useCallback((fresh: boolean): void => {
    const api = window.toto?.liveCoach
    const ask = fresh ? api?.briefRefresh : api?.briefGet
    const id = ++latest.current
    if (!ask) {
      setResult(UNAVAILABLE)
      return
    }
    setLoading(true)
    void (api?.intelBrief?.() ?? Promise.resolve(null)).then(
      (held) => {
        if (mounted.current && id === latest.current) setIntel(held)
      },
      () => undefined
    )
    void ask().then(
      (answer) => {
        if (!mounted.current || id !== latest.current) return
        setResult(answer)
        setLoading(false)
      },
      () => {
        if (!mounted.current || id !== latest.current) return
        setResult(UNAVAILABLE)
        setLoading(false)
      }
    )
  }, [])

  useEffect(
    () =>
      window.toto?.liveCoach?.onBriefDue?.(() => {
        setShown(true)
        load(false)
      }),
    [load]
  )

  return {
    shown,
    result,
    intel,
    loading,
    open: useCallback(() => {
      setShown(true)
      load(false)
    }, [load]),
    close: useCallback(() => setShown(false), []),
    refresh: useCallback(() => load(true), [load])
  }
}
