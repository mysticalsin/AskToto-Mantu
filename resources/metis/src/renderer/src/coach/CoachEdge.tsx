import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import {
  COACH_FIRST_OPEN_MS,
  COACH_HOVER_GRACE_MS,
  coachRevealTrigger,
  coachActionNotice,
  coachEdgeWantsOpen,
  initialCoachHover,
  isCoachEdgeLive,
  reduceCoachHover,
  type CoachEdgeAction,
  type CoachEdgeView
} from '@shared/coach-edge'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { LiveCoachMount } from '../components/live-coach/LiveCoachMount'
import type { CoachBriefApi } from '../lib/live-coach/use-coach-brief'
import type { LiveCoachApi } from '../lib/live-coach/use-live-coach'

const act = (action: CoachEdgeAction): void => void window.toto.coachEdge.act(action)

/** The overlay owns the engine; this window only draws what it published and sends taps back. */
export function CoachEdge(): JSX.Element | null {
  const [view, setView] = useState<CoachEdgeView | null>(null)
  const [hover, dispatch] = useReducer(reduceCoachHover, initialCoachHover())

  const [reveal, setReveal] = useState(false)
  const lastView = useRef<CoachEdgeView | null>(null)

  useEffect(
    () =>
      window.toto.coachEdge.onView((payload) => {
        const next = isCoachEdgeLive(payload) ? payload : null
        if (coachRevealTrigger(lastView.current, next)) setReveal(true)
        lastView.current = next
        setView(next)
      }),
    []
  )
  // First open after Accept shows the waiting line for a few seconds, then collapses to the tab.
  useEffect(() => {
    if (!reveal) return
    const timer = window.setTimeout(() => setReveal(false), COACH_FIRST_OPEN_MS)
    return () => window.clearTimeout(timer)
  }, [reveal])

  const open = coachEdgeWantsOpen(view, hover.open, reveal)
  useEffect(() => void (open ? window.toto.coachEdge.open() : window.toto.coachEdge.shut()), [open])
  useEffect(() => {
    if (!hover.grace) return
    const timer = window.setTimeout(() => dispatch({ type: 'grace-elapsed' }), COACH_HOVER_GRACE_MS)
    return () => window.clearTimeout(timer)
  }, [hover.grace, hover.hovering])

  const coach = useMemo<LiveCoachApi | null>(
    () =>
      view && {
        state: view.state,
        done: () => act('done'),
        notUseful: () => act('not-useful'),
        togglePause: () => act('toggle-pause'),
        confirmAction: () => act('cue-action'),
        userPaused: view.userPaused,
        consentNeeded: view.consentNeeded,
        answerConsent: (accepted) => act(accepted ? 'consent-accept' : 'consent-refuse'),
        harness: view.harness,
        enabled: true,
        aiReady: view.aiReady,
        actionNotice: coachActionNotice(view.actionNotice)
      },
    [view]
  )
  const brief = useMemo<CoachBriefApi | null>(
    () =>
      view && {
        ...view.brief,
        open: () => act('brief-open'),
        close: () => act('brief-close'),
        refresh: () => act('brief-refresh')
      },
    [view]
  )
  if (!view || !coach || !brief) return null
  return (
    <CoachEdgeSurface
      view={view}
      coach={coach}
      brief={brief}
      open={open}
      onEnter={() => dispatch({ type: 'enter' })}
      onLeave={() => dispatch({ type: 'leave' })}
    />
  )
}

/** What the edge window draws: the handle while shut, the coach panel (consent gate first) while open. */
export function CoachEdgeSurface({
  view,
  coach,
  brief,
  open,
  onEnter,
  onLeave
}: {
  view: CoachEdgeView
  coach: LiveCoachApi
  brief: CoachBriefApi
  open: boolean
  onEnter(): void
  onLeave(): void
}): JSX.Element {
  return (
    <div
      className="coach-edge"
      data-coach-edge="right"
      data-coach-open={open ? 'true' : 'false'}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      {open ? (
        <div className="coach-edge__panel">
          {/* The panel is never blank: while no call is live, or the coach has nothing to show, it says it is waiting. */}
          {!view.consentNeeded && (!view.listening || view.state.status === 'off') && (
            <p data-coach-waiting className="coach-edge__waiting">
              {LIVE_COACH_COPY.edgeWaiting}
            </p>
          )}
          <LiveCoachMount
            coach={coach}
            brief={brief}
            listening={view.listening}
            stopping={view.stopping}
            minimized={false}
            contentProtection={view.contentProtection}
            onOpenPrivacySettings={() => act('hide-it')}
          />
        </div>
      ) : (
        <button
          type="button"
          className="coach-edge__tab"
          aria-label="Show the coach"
          data-coach-affordance="right"
          onClick={onEnter}
        />
      )}
    </div>
  )
}

