import { useEffect, useState } from 'react'
import {
  COACH_POINTER_POLL_MS,
  coachPanelOpen,
  initialCoachEdge,
  reduceCoachEdge,
  type CoachEdgeEvent,
  type CoachEdgeState
} from '@shared/coach-edge'

const STORAGE_KEY = 'metis.coach.enabled'

function readEnabled(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * Fold rules live in shared/coach-edge.ts. This hook only clocks them.
 * The window frame stays fixed. The main process hears when the pointer
 * is inside the card so clicks outside it pass through.
 */
export function useCoachPanel(
  graceMs: number,
  peekMs: number
): {
  coachingEnabled: boolean
  coachPanelOpen: boolean
  pinned: boolean
  toggle: () => void
  pin: () => void
  park: () => void
  onEnter: () => void
  onLeave: () => void
} {
  const [state, setState] = useState<CoachEdgeState>(() =>
    readEnabled() ? { ...initialCoachEdge, enabled: true, phase: 'strip' } : initialCoachEdge
  )
  const dispatch = (event: CoachEdgeEvent): void => {
    setState((current) => reduceCoachEdge(current, event, graceMs, peekMs))
  }
  useEffect(() => {
    const id = window.setInterval(() => dispatch({ type: 'tick', at: Date.now() }), COACH_POINTER_POLL_MS)
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== STORAGE_KEY) return
      dispatch({ type: event.newValue === '1' ? 'enable' : 'disable' })
    }
    window.addEventListener('storage', onStorage)
    return () => {
      window.clearInterval(id)
      window.removeEventListener('storage', onStorage)
    }
  }, [graceMs, peekMs])
  useEffect(() => {
    let over = false
    const onMove = (event: PointerEvent): void => {
      const target = event.target instanceof Element ? event.target : null
      const onOpenCard = !!target?.closest('.right-edge-sidecar--open [data-coach-hit]')
      const nearEdge = window.innerWidth - event.clientX <= 64
      const hit = !!target?.closest('[data-coach-hit]') && (onOpenCard || nearEdge)
      if (hit === over) return
      over = hit
      window.toto?.coachEdgeHit?.(hit)
      dispatch(hit ? { type: 'enter' } : { type: 'leave', at: Date.now() })
    }
    window.addEventListener('pointermove', onMove)
    return () => window.removeEventListener('pointermove', onMove)
  }, [graceMs, peekMs])
  const write = (enabled: boolean): void => {
    try {
      localStorage.setItem(STORAGE_KEY, enabled ? '1' : '0')
    } catch {
      // a private window can refuse storage; the in-memory phase still updates
    }
  }
  return {
    coachingEnabled: state.enabled,
    coachPanelOpen: coachPanelOpen(state),
    pinned: state.phase === 'pinned',
    toggle: () => {
      write(!state.enabled)
      dispatch({ type: 'toggle' })
    },
    pin: () => dispatch({ type: state.phase === 'pinned' ? 'unpin' : 'pin' }),
    park: () => dispatch({ type: 'dismiss' }),
    onEnter: () => {
      window.toto?.coachEdgeHit?.(true)
      dispatch({ type: 'enter' })
    },
    onLeave: () => {
      window.toto?.coachEdgeHit?.(false)
      dispatch({ type: 'leave', at: Date.now() })
    }
  }
}
