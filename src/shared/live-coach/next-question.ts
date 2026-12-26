import { coachText } from './copy'
import type { CoachState } from './engine'
import { contextQuestion } from './live-context'
import { CHECKLIST_ITEMS, type CoachCue } from './types'

/** The cue on screen, only while the coach is on. */
export function visibleCue(state: CoachState): CoachCue | null {
  return state.status === 'on' ? state.arbiter.visible : null
}

/**
 * The one question to ask next. A commitment still open in the pre-call brief comes first, in the brief's own fixed
 * wording. Otherwise it is from the fixed table: the first item the coach has checked and found still open (never one
 * it could not check) that the visible cue is not already asking about. Derived on every render, so it cannot go
 * stale after feedback or a new analysis.
 */
export function nextQuestion(state: CoachState): string | null {
  if (state.status !== 'on') return null
  const fromBrief = contextQuestion(state.brief, state)
  if (fromBrief) return fromBrief
  if (state.scripted === false) return null
  const asked = visibleCue(state)?.item
  const item = CHECKLIST_ITEMS.find((i) => state.checklist[i] === 'open' && i !== asked)
  return item ? coachText(state.lang).ask[item] : null
}

/** Commitments captured so far, kept for after the call. */
export function followUpCount(state: CoachState): number {
  return state.captures.filter((c) => c.kind === 'commitment').length
}
