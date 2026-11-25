import { CUE_TTL_MS, type CoachCue, type CueType, type IntensityConfig, MAX_GAP_MS, MIN_GAP_FLOOR_MS } from './types'

const FRESH_MS = 45_000
const FRESH_COMMITMENT_MS = 30_000
const QUEUE_MAX = 3
const MUTE_AFTER_NOT_USEFUL = 2

export interface ArbiterState {
  visible: CoachCue | null
  shownAtMs: number
  lastShownAtMs: number
  /** Value of `lastShownAtMs` before the visible cue was shown, restored if quiet takes the cue back. */
  prevShownAtMs: number
  queue: CoachCue[]
  seenKeys: string[]
  notUsefulByType: Partial<Record<CueType, number>>
  feedback: { done: number; notUseful: number; timedOut: number }
}

export type ArbiterEvent =
  | { type: 'offer'; cues: readonly CoachCue[]; nowMs: number; quiet: boolean }
  | { type: 'tick'; nowMs: number; quiet: boolean }
  | { type: 'feedback'; verdict: 'done' | 'not-useful'; nowMs: number }

export function initialArbiter(): ArbiterState {
  return {
    visible: null,
    shownAtMs: 0,
    lastShownAtMs: Number.NEGATIVE_INFINITY,
    prevShownAtMs: Number.NEGATIVE_INFINITY,
    queue: [],
    seenKeys: [],
    notUsefulByType: {},
    feedback: { done: 0, notUseful: 0, timedOut: 0 }
  }
}

const isFresh = (cue: CoachCue, nowMs: number): boolean =>
  nowMs - cue.createdAtMs <= (cue.type === 'commitment' ? FRESH_COMMITMENT_MS : FRESH_MS)

const isMuted = (state: ArbiterState, type: CueType): boolean =>
  (state.notUsefulByType[type] ?? 0) >= MUTE_AFTER_NOT_USEFUL

/** True when a cue of this type would be turned away for good: the level never shows it, or two Skips muted it. */
export const cueTypeBlocked = (state: ArbiterState, type: CueType, cfg: IntensityConfig): boolean =>
  !cfg.shownTypes.includes(type) || isMuted(state, type)

const byPriority = (a: CoachCue, b: CoachCue): number => b.priority - a.priority || a.createdAtMs - b.createdAtMs

function usable(state: ArbiterState, cue: CoachCue, cfg: IntensityConfig, nowMs: number): boolean {
  return cfg.shownTypes.includes(cue.type) && !isMuted(state, cue.type) && isFresh(cue, nowMs)
}

function enqueue(queue: readonly CoachCue[], cues: readonly CoachCue[]): CoachCue[] {
  return [...queue, ...cues].sort(byPriority).slice(0, QUEUE_MAX)
}

function settle(state: ArbiterState, nowMs: number, quiet: boolean, cfg: IntensityConfig): ArbiterState {
  let next = state
  if (next.visible && nowMs >= next.shownAtMs + CUE_TTL_MS) {
    next = { ...next, visible: null, feedback: { ...next.feedback, timedOut: next.feedback.timedOut + 1 } }
  }
  if (quiet && next.visible) {
    const back = next.visible
    next = {
      ...next,
      visible: null,
      lastShownAtMs: next.prevShownAtMs,
      queue: enqueue(next.queue, [back]),
      seenKeys: next.seenKeys.filter((k) => k !== back.key)
    }
  }
  const queue = next.queue.filter((c) => usable(next, c, cfg, nowMs))
  next = queue.length === next.queue.length ? next : { ...next, queue }
  const gap = Math.min(Math.max(cfg.minGapMs, MIN_GAP_FLOOR_MS), MAX_GAP_MS)
  if (quiet || nowMs - next.lastShownAtMs < gap) return next
  const pick = next.queue.find((c) => !next.seenKeys.includes(c.key))
  if (!pick) return next
  // A visible cue gives way once the next one is due: one cue at a time, never a stack.
  const feedback = next.visible ? { ...next.feedback, timedOut: next.feedback.timedOut + 1 } : next.feedback
  return {
    ...next,
    feedback,
    visible: pick,
    shownAtMs: nowMs,
    prevShownAtMs: next.lastShownAtMs,
    lastShownAtMs: nowMs,
    queue: next.queue.filter((c) => c !== pick),
    seenKeys: [...next.seenKeys, pick.key]
  }
}

function acceptOffers(
  state: ArbiterState,
  cues: readonly CoachCue[],
  cfg: IntensityConfig,
  nowMs: number
): ArbiterState {
  const taken = new Set([...state.seenKeys, ...state.queue.map((c) => c.key)])
  if (state.visible) taken.add(state.visible.key)
  const fresh: CoachCue[] = []
  for (const cue of cues) {
    if (taken.has(cue.key) || !usable(state, cue, cfg, nowMs)) continue
    taken.add(cue.key)
    fresh.push(cue)
  }
  return fresh.length === 0 ? state : { ...state, queue: enqueue(state.queue, fresh) }
}

function applyFeedback(state: ArbiterState, verdict: 'done' | 'not-useful'): ArbiterState {
  const cue = state.visible
  if (!cue) return state
  if (verdict === 'done') {
    return { ...state, visible: null, feedback: { ...state.feedback, done: state.feedback.done + 1 } }
  }
  return {
    ...state,
    visible: null,
    notUsefulByType: { ...state.notUsefulByType, [cue.type]: (state.notUsefulByType[cue.type] ?? 0) + 1 },
    feedback: { ...state.feedback, notUseful: state.feedback.notUseful + 1 }
  }
}

/** One visible cue at a time. Pure: the clock and the quiet decision come in with the event. */
export function arbiterStep(state: ArbiterState, event: ArbiterEvent, cfg: IntensityConfig): ArbiterState {
  if (event.type === 'feedback') return applyFeedback(state, event.verdict)
  const accepted = event.type === 'offer' ? acceptOffers(state, event.cues, cfg, event.nowMs) : state
  return settle(accepted, event.nowMs, event.quiet, cfg)
}
