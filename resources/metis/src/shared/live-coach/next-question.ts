import type { CoachState } from './engine'
import type { CoachCue } from './types'

/** The cue on screen, only while the coach is on. */
export function visibleCue(_state: CoachState): CoachCue | null {
  return null
}

/** The one question to ask next, from a fixed table. */
export function nextQuestion(_state: CoachState): string | null {
  return null
}

/** Commitments captured so far, kept for after the call. */
export function followUpCount(_state: CoachState): number {
  return 0
}
