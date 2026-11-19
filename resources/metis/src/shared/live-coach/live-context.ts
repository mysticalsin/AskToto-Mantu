import type { CoachBrief } from './brief'
import type { CoachState } from './engine'
import type { CoachCue, CueLine } from './types'

/** At most one context line in this time. */
export const CONTEXT_EVERY_MS = 5 * 60_000
/** Context cue keys all start with this, so they can be told from every other cue. */
export const CONTEXT_KEY_PREFIX = 'context:'

/** A low-priority line from an open commitment in the brief, or null. */
export function contextLine(_brief: CoachBrief | null, _state: CoachState): CueLine | null {
  return null
}

/** The brief's own question for the first open commitment, or null. */
export function contextQuestion(_brief: CoachBrief | null, _state: CoachState): string | null {
  return null
}

/** The context line as an arbiter cue, or null while the last one is under 5 minutes old. */
export function contextOffer(
  _brief: CoachBrief | null,
  _state: CoachState,
  _nowMs: number,
  _lastOfferedAtMs: number
): CoachCue | null {
  return null
}

/** The brief as a short block of quoted data for the model check, or null when there is nothing to send. */
export function briefDigest(_brief: CoachBrief | null): string | null {
  return null
}
