import type { CoachCue, CueType, IntensityConfig } from './types'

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

export function arbiterStep(state: ArbiterState, _event: ArbiterEvent, _cfg: IntensityConfig): ArbiterState {
  return state
}
