import { useEffect, useMemo, useRef, useState, type Ref } from 'react'
import {
  COACH_FIRST_OPEN_MS,
  COACH_HOVER_GRACE_MS,
  coachActionNotice,
  coachEdgeContentHeight,
  isCoachEdgeLive,
  isCoachEdgeQuiet,
  isCoachEdgeRecap,
  type CoachEdgeAction,
  type CoachEdgeRecapPayload,
  type CoachEdgeView
} from '@shared/coach-edge'
import {
  COACH_EDGE_CLOSE_FALLBACK_MS,
  COACH_EDGE_ENTER_FALLBACK_MS,
  COACH_EDGE_REDUCED_CLOSE_FALLBACK_MS,
  COACH_EDGE_REDUCED_ENTER_FALLBACK_MS,
  coachEdgeMachineStep,
  initialCoachEdgeMachine,
  type CoachEdgeEffect,
  type CoachEdgeMachineEvent,
  type CoachEdgeMachineState,
  type CoachEdgePhase
} from '@shared/coach-edge-machine'
import { visibleCue } from '@shared/live-coach/next-question'
import { CoachBriefView } from '../components/live-coach/CoachBriefCard'
import { LiveCoachMount } from '../components/live-coach/LiveCoachMount'
import type { CoachBriefApi } from '../lib/live-coach/use-coach-brief'
import type { LiveCoachApi } from '../lib/live-coach/use-live-coach'

const act = (action: CoachEdgeAction): void => void window.toto.coachEdge.act(action)

type TimerKey = 'grace' | 'first' | 'enter' | 'close'

const prefersReduced = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** The overlay owns the engine; this window only draws what it published and sends taps back. */
export function CoachEdge(): JSX.Element | null {
  const [machine, setMachine] = useState<CoachEdgeMachineState>(() => ({
    ...initialCoachEdgeMachine(),
    reducedMotion: prefersReduced()
  }))
  const machineRef = useRef(machine)
  machineRef.current = machine
  const dispatchRef = useRef<(event: CoachEdgeMachineEvent) => void>(() => {})
  const timers = useRef<Partial<Record<TimerKey, number>>>({})
  const surfaceRef = useRef<HTMLDivElement | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const lastRaw = useRef<number | null>(null)
  const lastSent = useRef<number | null>(null)
  const frame = useRef(0)
  const holdWindowRef = useRef(false)
  const [quiet, setQuiet] = useState(false)
  const [recap, setRecap] = useState<CoachEdgeRecapPayload | null>(null)

  const clearTimer = (key: TimerKey): void => {
    const id = timers.current[key]
    if (id !== undefined) window.clearTimeout(id)
    timers.current[key] = undefined
  }

  const arm = (key: TimerKey, ms: number, event: CoachEdgeMachineEvent): void => {
    clearTimer(key)
    timers.current[key] = window.setTimeout(() => dispatchRef.current(event), ms)
  }

  const runEffect = (effect: CoachEdgeEffect): void => {
    const reduced = machineRef.current.reducedMotion
    switch (effect.type) {
      case 'open-window':
        void window.toto.coachEdge.open(lastSent.current ?? undefined)
        return
      case 'shut-window':
        // A recap or a quiet payload keeps this window. A live close does not move it beside the bar.
        if (holdWindowRef.current) return
        lastSent.current = null
        lastRaw.current = null
        void window.toto.coachEdge.shut()
        return
      case 'hold-on':
        act('hover-pause')
        return
      case 'hold-off':
        act('hover-resume')
        return
      case 'start-grace':
        arm('grace', COACH_HOVER_GRACE_MS, { type: 'grace-elapsed' })
        return
      case 'cancel-grace':
        clearTimer('grace')
        return
      case 'start-first-open':
        arm('first', COACH_FIRST_OPEN_MS, { type: 'first-open-elapsed' })
        return
      case 'cancel-first-open':
        clearTimer('first')
        return
      case 'start-enter-fallback':
        arm('enter', reduced ? COACH_EDGE_REDUCED_ENTER_FALLBACK_MS : COACH_EDGE_ENTER_FALLBACK_MS, {
          type: 'enter-done'
        })
        return
      case 'cancel-enter-fallback':
        clearTimer('enter')
        return
      case 'start-close-fallback':
        arm('close', reduced ? COACH_EDGE_REDUCED_CLOSE_FALLBACK_MS : COACH_EDGE_CLOSE_FALLBACK_MS, {
          type: 'exit-done'
        })
        return
      case 'cancel-close-fallback':
        clearTimer('close')
        return
    }
  }

  const commit = (event: CoachEdgeMachineEvent): void => {
    const next = coachEdgeMachineStep(machineRef.current, event)
    if (next.state === machineRef.current && next.effects.length === 0) return
    machineRef.current = next.state
    setMachine(next.state)
    for (const effect of next.effects) runEffect(effect)
  }

  const dispatch = (event: CoachEdgeMachineEvent): void => {
    // The window can grow under a still pointer, which never fires mouseenter.
    const mayClose = event.type === 'view' || event.type === 'first-open-elapsed' || event.type === 'grace-elapsed'
    const root = rootRef.current
    const inside =
      mayClose &&
      !machineRef.current.hovered &&
      root !== null &&
      typeof root.matches === 'function' &&
      root.matches(':hover')
    if (inside) commit({ type: 'pointer-enter' })
    commit(event)
  }
  dispatchRef.current = dispatch

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const apply = (): void => dispatchRef.current({ type: 'reduced-motion', value: mq.matches })
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [])

  useEffect(() => {
    let live = true
    const stop = window.toto.coachEdge.onView((payload) => {
      if (!live) return
      if (isCoachEdgeRecap(payload)) {
        holdWindowRef.current = true
        setQuiet(false)
        setRecap(payload)
        if (machineRef.current.view || machineRef.current.phase !== 'shut') {
          dispatchRef.current({ type: 'view', view: null })
        }
        return
      }
      if (isCoachEdgeQuiet(payload)) {
        holdWindowRef.current = true
        setQuiet(true)
        setRecap(null)
        if (machineRef.current.view || machineRef.current.phase !== 'shut') {
          dispatchRef.current({ type: 'view', view: null })
        }
        return
      }
      holdWindowRef.current = false
      setQuiet(false)
      setRecap(null)
      dispatchRef.current({ type: 'view', view: isCoachEdgeLive(payload) ? payload : null })
    })
    return () => {
      live = false
      stop()
    }
  }, [])

  useEffect(() => {
    if (machine.phase === 'shut') {
      lastRaw.current = null
      lastSent.current = null
    }
    const el = surfaceRef.current
    const measuring = machine.phase === 'opening' || machine.phase === 'open'
    if (!el || !measuring || typeof ResizeObserver === 'undefined') return
    let live = true
    const measure = (entry?: ResizeObserverEntry): void => {
      if (!live) return
      const box = entry?.borderBoxSize
      const block = Array.isArray(box) ? box[0]?.blockSize : undefined
      const raw = el.scrollHeight > 0 ? el.scrollHeight : typeof block === 'number' ? block : 0
      const height = coachEdgeContentHeight(raw, lastRaw.current)
      if (height === null) return
      lastRaw.current = raw
      if (height === lastSent.current) return
      lastSent.current = height
      void window.toto.coachEdge.open(height)
    }
    const schedule = (entry?: ResizeObserverEntry): void => {
      if (typeof requestAnimationFrame !== 'function') {
        measure(entry)
        return
      }
      if (frame.current) cancelAnimationFrame(frame.current)
      frame.current = requestAnimationFrame(() => {
        frame.current = 0
        measure(entry)
      })
    }
    const observer = new ResizeObserver((entries) => schedule(entries[entries.length - 1]))
    observer.observe(el)
    measure()
    return () => {
      live = false
      observer.disconnect()
      if (frame.current) cancelAnimationFrame(frame.current)
      frame.current = 0
    }
  }, [machine.phase])

  useEffect(
    () => () => {
      for (const key of ['grace', 'first', 'enter', 'close'] as const) clearTimer(key)
    },
    []
  )

  const view = machine.view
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
  if (recap) {
    return (
      <CoachRecapCard
        payload={recap}
        onEnter={() => {
          void window.toto.coachEdge.hit(true)
        }}
        onLeave={() => {
          void window.toto.coachEdge.hit(false)
        }}
      />
    )
  }
  if (quiet) return null
  if (!view || !coach || !brief) return null
  return (
    <CoachEdgeSurface
      view={view}
      coach={coach}
      brief={brief}
      phase={machine.phase}
      hasUnreadCue={machine.hasUnreadCue}
      rootRef={rootRef}
      surfaceRef={surfaceRef}
      onEnter={() => {
        void window.toto.coachEdge.hit(true)
        dispatch({ type: 'pointer-enter' })
      }}
      onLeave={() => {
        void window.toto.coachEdge.hit(false)
        dispatch({ type: 'pointer-leave' })
      }}
      onFocus={() => dispatch({ type: 'focus-in' })}
      onBlur={() => dispatch({ type: 'focus-out' })}
      onAnimationEnd={(name) => {
        if (name.includes('coach-edge-in')) dispatch({ type: 'enter-done' })
        else if (name.includes('coach-edge-out')) dispatch({ type: 'exit-done' })
      }}
    />
  )
}

/** The switch is off and no recap is due. No card, so nothing sits beside the top bar. */
export function CoachEdgeQuiet(): null {
  return null
}

/** The pre-meeting recap, stuck to the top right. It does not take focus. */
export function CoachRecapCard({
  payload,
  onEnter,
  onLeave
}: {
  payload: CoachEdgeRecapPayload
  onEnter(): void
  onLeave(): void
}): JSX.Element {
  const brief: CoachBriefApi = {
    ...payload.brief,
    open: () => act('brief-open'),
    close: () => act('brief-close'),
    refresh: () => act('brief-refresh')
  }
  return (
    <div className="coach-edge" data-coach-edge="right" data-coach-slot="recap" data-coach-open="true" data-coach-phase="opening">
      <div
        className="coach-edge__slot coach-edge__slot--top coach-edge__slot--opening"
        onMouseEnter={onEnter}
        onMouseLeave={onLeave}
      >
        <div className="live-coach-surface">
          <CoachBriefView brief={brief} />
        </div>
      </div>
    </div>
  )
}

/** What the edge window draws: the resting rail while shut, the coach panel while it opens, shows, or closes. */
export function CoachEdgeSurface({
  view,
  coach,
  brief,
  phase,
  hasUnreadCue = false,
  rootRef,
  surfaceRef,
  onEnter,
  onLeave,
  onFocus,
  onBlur,
  onAnimationEnd
}: {
  view: CoachEdgeView
  coach: LiveCoachApi
  brief: CoachBriefApi
  phase: CoachEdgePhase
  hasUnreadCue?: boolean
  rootRef?: Ref<HTMLDivElement>
  surfaceRef?: Ref<HTMLDivElement>
  onEnter(): void
  onLeave(): void
  onFocus?(): void
  onBlur?(): void
  onAnimationEnd?(name: string): void
}): JSX.Element {
  const open = phase !== 'shut'
  const showRecap = open && !view.listening && !view.stopping
  const showCoach = open && view.listening && !view.stopping && (view.consentNeeded || visibleCue(view.state) !== null)
  const slot = (where: 'top' | 'lower', body: JSX.Element): JSX.Element => (
    <div
      className={`coach-edge__slot coach-edge__slot--${where} coach-edge__slot--${phase}`}
      data-coach-slot={where === 'top' ? 'recap' : 'coach'}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      onAnimationEnd={(event) => {
        if (event.target !== event.currentTarget) return
        onAnimationEnd?.(event.animationName)
      }}
    >
      <div className="live-coach-surface" ref={surfaceRef}>
        {body}
      </div>
    </div>
  )
  return (
    <div
      ref={rootRef}
      className="coach-edge"
      data-coach-edge="right"
      data-coach-phase={phase}
      data-coach-open={open ? 'true' : 'false'}
      onFocus={onFocus}
      onBlur={(event) => {
        const next = event.relatedTarget
        if (next instanceof Node && event.currentTarget.contains(next)) return
        onBlur?.()
      }}
    >
      {showRecap &&
        slot(
          'top',
          <LiveCoachMount
            coach={coach}
            brief={brief}
            listening={view.listening}
            stopping={view.stopping}
            minimized={false}
            contentProtection={view.contentProtection}
            onOpenPrivacySettings={() => act('hide-it')}
          />
        )}
      {showCoach &&
        slot(
          'lower',
          <LiveCoachMount
            coach={coach}
            brief={brief}
            listening={view.listening}
            stopping={view.stopping}
            minimized={false}
            contentProtection={view.contentProtection}
            onOpenPrivacySettings={() => act('hide-it')}
          />
        )}
      {!open && (
        <button
          type="button"
          className="coach-edge__tab"
          aria-label="Show the coach"
          data-coach-affordance="right"
          onClick={onEnter}
        >
          <span
            className="coach-edge__pill"
            aria-hidden="true"
            data-listening={view.listening && !view.stopping ? 'true' : 'false'}
            data-has-cue={hasUnreadCue ? 'true' : 'false'}
          />
        </button>
      )}
    </div>
  )
}
