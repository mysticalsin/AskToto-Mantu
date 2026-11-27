import { useEffect, useRef } from 'react'
import { applyCoachEdgeAction, coachEdgeQuiet, coachEdgeRecap, coachEdgeView } from '../../lib/live-coach/coach-edge-bridge'
import { useCoachBrief } from '../../lib/live-coach/use-coach-brief'
import type { LiveCoachApi } from '../../lib/live-coach/use-live-coach'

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
 * While the live coach is off, the five-minute recap can still open. It is not a live view.
 * With no recap, the quiet payload keeps the window from becoming a live coach. It draws no card.
 */
function CoachEdgeRecapWatch(): null {
  const brief = useCoachBrief()
  const latest = useRef(brief)
  latest.current = brief
  useEffect(() => {
    const api = window.toto?.coachEdge
    if (!api) return
    void api.publish(brief.shown ? coachEdgeRecap(brief) : coachEdgeQuiet())
  }, [brief.shown, brief.loading, brief.result, brief.intel])
  useEffect(() => {
    if (!brief.shown) return
    return window.toto?.coachEdge?.onAct((action) => {
      const held = latest.current
      applyCoachEdgeAction(action, {
        coach: {
          done() {},
          notUseful() {},
          togglePause() {},
          answerConsent() {}
        },
        brief: held,
        hideIt() {}
      })
    })
  }, [brief.shown])
  return null
}

/**
 * The overlay's side of the right-edge coach. While the switch is off it does not publish a live view.
 * Turning the switch on publishes the live view through the same window. The recap can show with the switch off.
 */
export function CoachEdgePublisher(props: PublisherProps): JSX.Element | null {
  const on = props.coach.enabled === true
  return on ? <CoachEdgeLivePublisher {...props} /> : <CoachEdgeRecapWatch />
}
