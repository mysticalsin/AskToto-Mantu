/**
 * Pure open/shut choreography for the coach edge window. No DOM and no Electron: the window applies the effects.
 * A close always passes through `closing` before `shut-window`, so a pointer, a cue, or a brief can cancel it.
 */
import { coachRevealTrigger, type CoachEdgeView } from './coach-edge'
import { visibleCue } from './live-coach/next-question'

export const COACH_EDGE_CLOSE_FALLBACK_MS = 280
export const COACH_EDGE_ENTER_FALLBACK_MS = 340
export const COACH_EDGE_REDUCED_CLOSE_FALLBACK_MS = 140
export const COACH_EDGE_REDUCED_ENTER_FALLBACK_MS = 160

export type CoachEdgePhase = 'shut' | 'opening' | 'open' | 'closing'

export interface CoachEdgeMachineState {
  phase: CoachEdgePhase
  hovered: boolean
  focused: boolean
  graceActive: boolean
  firstOpenActive: boolean
  cueOpenId: string | null
  hasUnreadCue: boolean
  reducedMotion: boolean
  /** The person parked the panel. A cue does not reopen it; a pointer enter does. */
  folded: boolean
  /** The person locked the panel open. Hovering away or losing focus never folds it. */
  locked: boolean
  /** Local Coach tool (Prep) is active while idle, anchoring the panel open. */
  localToolActive: boolean
  /** Latest live view. Null when the coach is off. */
  view: CoachEdgeView | null
  /** True after hold-on until hold-off, so the pair is emitted once. */
  holding: boolean
}

export type CoachEdgeMachineEvent =
  | { type: 'view'; view: CoachEdgeView | null }
  | { type: 'pointer-enter' }
  | { type: 'explicit-open' }
  | { type: 'pointer-leave' }
  | { type: 'focus-in' }
  | { type: 'focus-out' }
  | { type: 'grace-elapsed' }
  | { type: 'first-open-elapsed' }
  | { type: 'enter-done' }
  | { type: 'exit-done' }
  | { type: 'fold' }
  | { type: 'toggle-lock' }
  | { type: 'tool-active'; active: boolean }
  | { type: 'reduced-motion'; value: boolean }

export type CoachEdgeEffect =
  | { type: 'open-window' }
  | { type: 'shut-window' }
  | { type: 'start-close-fallback' }
  | { type: 'cancel-close-fallback' }
  | { type: 'start-enter-fallback' }
  | { type: 'cancel-enter-fallback' }
  | { type: 'start-grace' }
  | { type: 'cancel-grace' }
  | { type: 'start-first-open' }
  | { type: 'cancel-first-open' }
  | { type: 'hold-on' }
  | { type: 'hold-off' }

export interface CoachEdgeStep {
  state: CoachEdgeMachineState
  effects: CoachEdgeEffect[]
}

export function initialCoachEdgeMachine(): CoachEdgeMachineState {
  return {
    phase: 'shut',
    hovered: false,
    focused: false,
    graceActive: false,
    firstOpenActive: false,
    cueOpenId: null,
    hasUnreadCue: false,
    reducedMotion: false,
    folded: false,
    locked: false,
    localToolActive: false,
    view: null,
    holding: false
  }
}

const cueOf = (view: CoachEdgeView | null): string | null => {
  if (!view?.enabled) return null
  return visibleCue(view.state)?.id ?? null
}

const callLive = (view: CoachEdgeView | null): boolean => !!view?.enabled && view.listening && !view.stopping

const toolOpen = (view: CoachEdgeView | null): boolean =>
  !!view?.enabled && (view.openTool === 'prep' || view.openTool === 'demo') && !view.listening && !view.stopping

/** Open for a reason other than the first-reveal timer or the leave grace. */
const anchored = (state: CoachEdgeMachineState): boolean => {
  const view = state.view
  if (!view?.enabled) return false
  if (state.locked) return true
  if (state.hovered || state.focused) return true
  if (view.consentNeeded && view.listening && !view.stopping) return true
  if (view.brief.shown && !view.listening && !view.stopping) return true
  if (state.localToolActive && !view.listening && !view.stopping) return true
  if (toolOpen(view)) return true
  return cueOf(view) !== null
}

const wantsOpen = (state: CoachEdgeMachineState): boolean => {
  if (state.folded) return false
  const view = state.view
  if (!view?.enabled) return false
  if (state.locked) return true
  if (state.hovered || state.focused || state.graceActive || state.firstOpenActive) return true
  if (view.consentNeeded && view.listening && !view.stopping) return true
  if (view.brief.shown && !view.listening && !view.stopping) return true
  if (state.localToolActive && !view.listening && !view.stopping) return true
  if (toolOpen(view)) return true
  return cueOf(view) !== null
}

function syncHold(state: CoachEdgeMachineState, effects: CoachEdgeEffect[]): CoachEdgeMachineState {
  const should = (state.hovered || state.focused) && cueOf(state.view) !== null
  if (should === state.holding) return state
  effects.push({ type: should ? 'hold-on' : 'hold-off' })
  return { ...state, holding: should }
}

function paint(state: CoachEdgeMachineState): CoachEdgeMachineState {
  const cue = cueOf(state.view)
  const shut = state.phase === 'shut'
  return { ...state, cueOpenId: shut ? null : cue, hasUnreadCue: shut && cue !== null }
}

function finish(state: CoachEdgeMachineState, effects: CoachEdgeEffect[]): CoachEdgeStep {
  return { state: paint(syncHold(state, effects)), effects }
}

function applyPhase(state: CoachEdgeMachineState, effects: CoachEdgeEffect[]): CoachEdgeStep {
  const want = wantsOpen(state)
  let next = state
  if (want) {
    if (next.phase === 'shut') {
      effects.push({ type: 'open-window' }, { type: 'start-enter-fallback' })
      next = { ...next, phase: 'opening' }
    } else if (next.phase === 'closing') {
      effects.push({ type: 'cancel-close-fallback' }, { type: 'open-window' }, { type: 'start-enter-fallback' })
      next = { ...next, phase: 'opening' }
    }
  } else if (next.phase === 'open' || next.phase === 'opening') {
    if (next.phase === 'opening') effects.push({ type: 'cancel-enter-fallback' })
    effects.push({ type: 'start-close-fallback' })
    next = { ...next, phase: 'closing' }
  }
  return finish(next, effects)
}

/** The window is going away with the view, so there is no panel left to animate shut. */
function forceShut(state: CoachEdgeMachineState, effects: CoachEdgeEffect[]): CoachEdgeMachineState {
  if (state.graceActive) effects.push({ type: 'cancel-grace' })
  if (state.firstOpenActive) effects.push({ type: 'cancel-first-open' })
  if (state.phase === 'opening') effects.push({ type: 'cancel-enter-fallback' })
  if (state.phase === 'closing') effects.push({ type: 'cancel-close-fallback' })
  if (state.phase !== 'shut') effects.push({ type: 'shut-window' })
  return { ...state, phase: 'shut', graceActive: false, firstOpenActive: false }
}

export function coachEdgeMachineStep(state: CoachEdgeMachineState, event: CoachEdgeMachineEvent): CoachEdgeStep {
  switch (event.type) {
    case 'reduced-motion':
      if (state.reducedMotion === event.value) return { state, effects: [] }
      return { state: { ...state, reducedMotion: event.value }, effects: [] }
    case 'enter-done':
      if (state.phase !== 'opening') return { state, effects: [] }
      return applyPhase({ ...state, phase: 'open' }, [{ type: 'cancel-enter-fallback' }])
    case 'exit-done': {
      if (state.phase !== 'closing') return { state, effects: [] }
      if (wantsOpen(state)) return applyPhase(state, [{ type: 'cancel-close-fallback' }])
      return finish({ ...state, phase: 'shut' }, [{ type: 'cancel-close-fallback' }, { type: 'shut-window' }])
    }
    case 'grace-elapsed':
      return applyPhase({ ...state, graceActive: false }, state.graceActive ? [{ type: 'cancel-grace' }] : [])
    case 'first-open-elapsed':
      return applyPhase({ ...state, firstOpenActive: false }, [{ type: 'cancel-first-open' }])
    case 'pointer-enter': {
      const effects: CoachEdgeEffect[] = state.graceActive ? [{ type: 'cancel-grace' }] : []
      return applyPhase({ ...state, hovered: true, graceActive: false, folded: false }, effects)
    }
    case 'explicit-open': {
      const effects: CoachEdgeEffect[] = state.graceActive ? [{ type: 'cancel-grace' }] : []
      return applyPhase({ ...state, hovered: true, locked: true, graceActive: false, folded: false }, effects)
    }
    case 'fold': {
      const effects: CoachEdgeEffect[] = []
      if (state.graceActive) effects.push({ type: 'cancel-grace' })
      if (state.firstOpenActive) effects.push({ type: 'cancel-first-open' })
      return applyPhase(
        {
          ...state,
          folded: true,
          locked: false,
          localToolActive: false,
          hovered: false,
          focused: false,
          graceActive: false,
          firstOpenActive: false
        },
        effects
      )
    }
    case 'toggle-lock': {
      const locked = !state.locked
      const effects: CoachEdgeEffect[] = []
      if (locked && state.graceActive) effects.push({ type: 'cancel-grace' })
      return applyPhase(
        {
          ...state,
          locked,
          ...(locked ? { folded: false, graceActive: false } : {})
        },
        effects
      )
    }
    case 'tool-active': {
      if (state.localToolActive === event.active) return { state, effects: [] }
      return applyPhase(
        {
          ...state,
          localToolActive: event.active,
          ...(event.active ? { folded: false } : {})
        },
        []
      )
    }
    case 'focus-in':
      return applyPhase({ ...state, focused: true }, [])
    case 'focus-out':
      return applyPhase({ ...state, focused: false }, [])
    case 'pointer-leave': {
      let next: CoachEdgeMachineState = { ...state, hovered: false, graceActive: false }
      const effects: CoachEdgeEffect[] = []
      if (!wantsOpen(next) && (next.phase === 'open' || next.phase === 'opening')) {
        next = { ...next, graceActive: true }
        effects.push({ type: 'start-grace' })
      } else if (state.graceActive) effects.push({ type: 'cancel-grace' })
      return applyPhase(next, effects)
    }
    case 'view': {
      const effects: CoachEdgeEffect[] = []
      if (!event.view?.enabled) {
        return finish(
          forceShut({ ...state, view: event.view, folded: false, locked: false, localToolActive: false }, effects),
          effects
        )
      }
      const prev = state.view
      const callStarted = !callLive(prev) && callLive(event.view)
      const callEnded = callLive(prev) && !callLive(event.view)
      const consentAnswered = prev !== null && prev.enabled && prev.consentNeeded && !event.view.consentNeeded
      const explicitToolRequest =
        toolOpen(event.view) && event.view.openToolSeq !== undefined && event.view.openToolSeq !== prev?.openToolSeq
      const explicitOpenRequest =
        event.view.openRequestSeq !== undefined && event.view.openRequestSeq !== prev?.openRequestSeq
      let next: CoachEdgeMachineState = {
        ...state,
        view: event.view,
        ...(event.view.listening ? { localToolActive: false } : {}),
        ...(callStarted || explicitToolRequest || explicitOpenRequest ? { folded: false } : {}),
        ...(explicitOpenRequest ? { locked: true } : {})
      }
      if ((!next.folded && coachRevealTrigger(state.view, event.view)) || explicitOpenRequest) {
        next = { ...next, firstOpenActive: true }
        effects.push({ type: 'cancel-first-open' }, { type: 'start-first-open' })
      }
      // Ending the call drops the first reveal and any leave-grace.
      // A cue, the pointer, focus, or a brief can still hold the window.
      // Answering consent in the same step still earns its own reveal.
      if (callEnded && !consentAnswered) {
        if (next.firstOpenActive) {
          next = { ...next, firstOpenActive: false }
          effects.push({ type: 'cancel-first-open' })
        }
        if (next.graceActive && !anchored(next)) {
          next = { ...next, graceActive: false }
          effects.push({ type: 'cancel-grace' })
        }
      }
      if (wantsOpen({ ...next, graceActive: false })) {
        if (next.graceActive) effects.push({ type: 'cancel-grace' })
        next = { ...next, graceActive: false }
      }
      return applyPhase(next, effects)
    }
  }
}
