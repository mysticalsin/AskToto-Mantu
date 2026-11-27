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
 * The overlay's side of the right-edge coach. While the switch is off it does not publish a live view.
 * A due recap publishes the recap card. Otherwise it publishes the quiet payload, which draws no card.
 * Turning the switch on publishes the live view through the same window.
 */
export function CoachEdgePublisher(props: PublisherProps): JSX.Element | null {
  const on = props.coach.enabled === true
  const brief = useCoachBrief()
  const latest = useRef(brief)
  latest.current = brief
  useEffect(() => {
    if (on) return
    const api = window.toto?.coachEdge
    if (!api) return
    void api.publish(brief.shown ? coachEdgeRecap(brief) : coachEdgeQuiet())
  }, [on, brief.shown, brief.loading, brief.result, brief.intel])
  useEffect(() => {
    if (on || !brief.shown) return
    return window.toto?.coachEdge?.onAct((action) => {
      applyCoachEdgeAction(action, {
        coach: {
          done() {},
          notUseful() {},
          togglePause() {},
          answerConsent() {}
        },
        brief: latest.current,
        hideIt() {}
      })
    })
  }, [on, brief.shown])
  return on ? <CoachEdgeLivePublisher {...props} /> : null
}
