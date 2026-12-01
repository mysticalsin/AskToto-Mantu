import { cueTokens, jaccardSimilarity } from './insight-verify'
import { CUE_TTL_MS, type CoachCue, type CueType, type IntensityConfig, MAX_GAP_MS, MIN_GAP_FLOOR_MS } from './types'

const FRESH_MS = 45_000
const FRESH_COMMITMENT_MS = 30_000
const QUEUE_MAX = 3
const MUTE_AFTER_NOT_USEFUL = 2
const RECENT_TOKEN_SETS = 10
const SIMILAR_AT = 0.55
const URGENT_PRIORITY = 50
const LOW_PRIORITY_LIMIT = 30
const INSIGHT_TYPES = new Set<CueType>(['answer', 'objection', 'risk', 'next-move', 'recap'])

/** Least time before the same grounded kind may show again. A recap is once per meeting. */
export const INSIGHT_COOLDOWN_MS: Partial<Record<CueType, number>> = {
  answer: 10_000,
  objection: 45_000,
  'next-move': 60_000,
  risk: 120_000,
  recap: Number.POSITIVE_INFINITY
}

export interface ArbiterState {
  visible: CoachCue | null
  shownAtMs: number
  lastShownAtMs: number
  /** Value of `lastShownAtMs` before the visible cue was shown, restored if quiet takes the cue back. */
  prevShownAtMs: number
  queue: CoachCue[]
  seenKeys: string[]
  notUsefulByType: Partial<Record<CueType, number>>
  /** When each grounded kind was last shown. Absent means it has not been shown this meeting. */
  lastShownByType: Partial<Record<CueType, number>>
  /** Token sets of the last ten shown cues, oldest first. */
  recentTokens: string[][]
  feedback: { done: number; notUseful: number; timedOut: number }
  /** Set while the person is reading the visible cue. Null means the countdown runs. */
  pausedAtMs: number | null
}

export type ArbiterEvent =
  | { type: 'offer'; cues: readonly CoachCue[]; nowMs: number; quiet: boolean }
  | { type: 'tick'; nowMs: number; quiet: boolean }
  | { type: 'feedback'; verdict: 'done' | 'not-useful'; nowMs: number }
  | { type: 'hold'; held: boolean; nowMs: number }

export function initialArbiter(): ArbiterState {
  return {
    visible: null,
    shownAtMs: 0,
    lastShownAtMs: Number.NEGATIVE_INFINITY,
    prevShownAtMs: Number.NEGATIVE_INFINITY,
    queue: [],
    seenKeys: [],
    notUsefulByType: {},
    lastShownByType: {},
    recentTokens: [],
    feedback: { done: 0, notUseful: 0, timedOut: 0 },
    pausedAtMs: null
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

function onCooldown(state: ArbiterState, cue: CoachCue, nowMs: number): boolean {
  const wait = INSIGHT_COOLDOWN_MS[cue.type]
  if (wait === undefined) return false
  const last = state.lastShownByType[cue.type]
  return last !== undefined && nowMs - last < wait
}

function tooSimilar(state: ArbiterState, cue: CoachCue): boolean {
  if (!INSIGHT_TYPES.has(cue.type)) return false
  const tokens = cueTokens(`${cue.say} ${cue.why}`)
  return state.recentTokens.some((prev) => jaccardSimilarity(tokens, prev) >= SIMILAR_AT)
}

function usable(state: ArbiterState, cue: CoachCue, cfg: IntensityConfig, nowMs: number): boolean {
  return (
    cfg.shownTypes.includes(cue.type) &&
    !isMuted(state, cue.type) &&
    isFresh(cue, nowMs) &&
    !onCooldown(state, cue, nowMs) &&
    !tooSimilar(state, cue)
  )
}

function enqueue(queue: readonly CoachCue[], cues: readonly CoachCue[]): CoachCue[] {
  return [...queue, ...cues].sort(byPriority).slice(0, QUEUE_MAX)
}

const released = (state: ArbiterState): ArbiterState =>
  state.pausedAtMs === null ? state : { ...state, pausedAtMs: null }

function settle(state: ArbiterState, nowMs: number, quiet: boolean, cfg: IntensityConfig): ArbiterState {
  let next = state
  const held = next.pausedAtMs !== null && next.visible !== null
  if (!held && next.visible && nowMs >= next.shownAtMs + CUE_TTL_MS) {
    next = released({
      ...next,
      visible: null,
      feedback: { ...next.feedback, timedOut: next.feedback.timedOut + 1 }
    })
  }
  if (quiet && next.visible) {
    const back = next.visible
    const stamped = next.lastShownByType[back.type] === next.shownAtMs
    const lastShownByType = { ...next.lastShownByType }
    if (stamped) delete lastShownByType[back.type]
    next = released({
      ...next,
      visible: null,
      lastShownAtMs: next.prevShownAtMs,
      lastShownByType,
      recentTokens: stamped ? next.recentTokens.slice(0, -1) : next.recentTokens,
      queue: enqueue(next.queue, [back]),
      seenKeys: next.seenKeys.filter((k) => k !== back.key)
    })
  }
  const queue = next.queue.filter((c) => usable(next, c, cfg, nowMs))
  next = queue.length === next.queue.length ? next : { ...next, queue }
  if (next.pausedAtMs !== null && next.visible !== null) return next
  if (quiet) return next
  const pick = next.queue.find((c) => !next.seenKeys.includes(c.key))
  if (!pick) return next
  const gap = Math.min(Math.max(cfg.minGapMs, MIN_GAP_FLOOR_MS), MAX_GAP_MS)
  const urgentPreempt =
    INSIGHT_TYPES.has(pick.type) &&
    pick.priority >= URGENT_PRIORITY &&
    (next.visible === null || next.visible.priority < LOW_PRIORITY_LIMIT)
  const requiredGap = urgentPreempt ? MIN_GAP_FLOOR_MS : gap
  if (nowMs - next.lastShownAtMs < requiredGap) return next
  // A visible cue gives way once the next one is due: one cue at a time, never a stack.
  const feedback = next.visible ? { ...next.feedback, timedOut: next.feedback.timedOut + 1 } : next.feedback
  return {
    ...next,
    feedback,
    visible: pick,
    pausedAtMs: null,
    shownAtMs: nowMs,
    prevShownAtMs: next.lastShownAtMs,
    lastShownAtMs: nowMs,
    queue: next.queue.filter((c) => c !== pick),
    seenKeys: [...next.seenKeys, pick.key],
    lastShownByType: { ...next.lastShownByType, [pick.type]: nowMs },
    recentTokens: [...next.recentTokens, cueTokens(`${pick.say} ${pick.why}`)].slice(-RECENT_TOKEN_SETS)
  }
}

/** A second hold does not move the original mark. Releasing gives back exactly the time spent reading. */
function applyHold(state: ArbiterState, held: boolean, nowMs: number): ArbiterState {
  if (held) {
    if (state.visible === null || state.pausedAtMs !== null) return state
    return { ...state, pausedAtMs: nowMs }
  }
  if (state.pausedAtMs === null) return state
  const shift = Math.max(0, nowMs - state.pausedAtMs)
  const shownAtMs = state.visible === null ? state.shownAtMs : state.shownAtMs + shift
  return { ...state, pausedAtMs: null, shownAtMs }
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
    return released({ ...state, visible: null, feedback: { ...state.feedback, done: state.feedback.done + 1 } })
  }
  return released({
    ...state,
    visible: null,
    notUsefulByType: { ...state.notUsefulByType, [cue.type]: (state.notUsefulByType[cue.type] ?? 0) + 1 },
    feedback: { ...state.feedback, notUseful: state.feedback.notUseful + 1 }
  })
}

/** One visible cue at a time. Pure: the clock and the quiet decision come in with the event. */
export function arbiterStep(state: ArbiterState, event: ArbiterEvent, cfg: IntensityConfig): ArbiterState {
  if (event.type === 'feedback') return applyFeedback(state, event.verdict)
  if (event.type === 'hold') return applyHold(state, event.held, event.nowMs)
  const accepted = event.type === 'offer' ? acceptOffers(state, event.cues, cfg, event.nowMs) : state
  return settle(accepted, event.nowMs, event.quiet, cfg)
}
