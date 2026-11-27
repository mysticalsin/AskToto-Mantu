import { useEffect, useRef } from 'react'
import { applyCoachEdgeAction, coachEdgeOff, coachEdgeView } from '../../lib/live-coach/coach-edge-bridge'
import { useCoachBrief } from '../../lib/live-coach/use-coach-brief'
import type { LiveCoachApi } from '../../lib/live-coach/use-live-coach'
import { CoachQuietSlide } from './CoachQuietSlide'

interface PublisherProps {
  coach: LiveCoachApi
  listening: boolean
  stopping: boolean
  contentProtection: boolean
  onHideIt(): void
}

/** Only mounted while the coach is on. It asks for the brief, publishes the view and applies the edge window's taps. */
export function CoachEdgeLivePublisher({
  coach,
  listening,
  stopping,
  contentProtection,
  onHideIt
}: PublisherProps): null {
  const brief = useCoachBrief()
  const latest = useRef({ coach, brief, onHideIt })
  latest.current = { coach, brief, onHideIt }

  useEffect(() => {
    void window.toto?.coachEdge?.publish(coachEdgeView({ coach, brief, listening, stopping, contentProtection }))
    // The hook hands back a new object each render; only what it holds decides whether the view changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coach, brief.shown, brief.loading, brief.result, brief.intel, listening, stopping, contentProtection])

  useEffect(
    () =>
      window.toto?.coachEdge?.onAct((action) => {
        const { coach: c, brief: b, onHideIt: hide } = latest.current
        applyCoachEdgeAction(action, { coach: c, brief: b, hideIt: hide })
      }),
    []
  )
  return null
}

/**
 * The overlay's side of the right-edge coach. It runs nothing and sends nothing while the coach is off: the one message
 * it ever sends then is the single "off" after the switch goes from on to off, which closes the edge window.
 */
export function CoachEdgePublisher(props: PublisherProps): JSX.Element | null {
  const on = props.coach.enabled === true
  const wasOn = useRef(false)
  useEffect(() => {
    if (!on && wasOn.current) void window.toto?.coachEdge?.publish(coachEdgeOff())
    wasOn.current = on
  }, [on])
  // Off: one quiet card in this window. Nothing is published, so the edge window stays shut.
  return on ? <CoachEdgeLivePublisher {...props} /> : <CoachQuietSlide />
}
