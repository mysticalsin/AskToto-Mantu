/**
 * Dictation gestures (G22): how the chord watcher's verdicts map onto the session in hold mode and in toggle mode. Pure.
 *
 * Hold mode (the default) passes every verdict through: `armed` opens a turn, `released` seals it.
 *
 * Toggle mode is press once to start and press again to stop. The watcher only reports a press once it has been held
 * for its threshold, so a "press" here is a quick hold. The first such press becomes a latched (hands-free) start, the
 * next one ends it, and the key-up that follows each press is ignored. A double press (`latched`) and every
 * cancellation (another key, a lock, a suspend) keep meaning what they always meant.
 */
import type { ChordWatcherEvent } from '../../voice/chord-watcher'

export type DictationGestureMode = 'hold' | 'toggle'

export function adaptChordEvent(
  mode: DictationGestureMode,
  turnActive: boolean,
  event: ChordWatcherEvent
): ChordWatcherEvent | null {
  if (mode === 'hold') return event
  switch (event.type) {
    case 'armed':
      return turnActive ? { type: 'latch-ended', reason: 'press' } : { type: 'latched' }
    case 'released':
      // The key-up of a press is not the end of a toggled dictation. The cap is: nothing may listen forever.
      return event.reason === 'cap' ? { type: 'latch-ended', reason: 'cap' } : null
    default:
      return event
  }
}

export const DEFAULT_HOLD_DEBOUNCE_MS = 60

export interface HoldDebounceGuard {
  /** Record a release candidate timestamp (ms). Preserves the first pending timestamp until settled or reset. */
  onReleaseCandidate(nowMs: number): void
  /**
   * Record that the hold trigger came back down at `nowMs`.
   * Returns `true` when a micro-flicker release (< debounceMs) was absorbed.
   */
  onHoldResumed(nowMs: number): boolean
  /** True once a pending release has stayed released for at least `debounceMs`. */
  shouldCommitRelease(nowMs: number): boolean
  /** True while a release candidate is waiting out the debounce window. */
  pending(): boolean
  /** Clear any pending release state (e.g. turn ended, cancelled, or locked hands-free). */
  reset(): void
}

/**
 * Pure timestamp-based debounce guard protecting Hold-to-Talk from accidental Fn/modifier micro-flicker
 * releases shorter than `debounceMs` (default 60ms). Uses zero timers.
 */
export function createHoldDebounceGuard(debounceMs = DEFAULT_HOLD_DEBOUNCE_MS): HoldDebounceGuard {
  const windowMs = Math.max(0, Math.floor(debounceMs))
  let candidateAtMs: number | null = null

  return {
    onReleaseCandidate(nowMs: number): void {
      if (candidateAtMs === null) candidateAtMs = nowMs
    },
    onHoldResumed(nowMs: number): boolean {
      if (candidateAtMs === null) return false
      const elapsed = nowMs - candidateAtMs
      candidateAtMs = null
      return elapsed >= 0 && elapsed < windowMs
    },
    shouldCommitRelease(nowMs: number): boolean {
      if (candidateAtMs === null) return false
      return nowMs - candidateAtMs >= windowMs
    },
    pending(): boolean {
      return candidateAtMs !== null
    },
    reset(): void {
      candidateAtMs = null
    }
  }
}

export interface HoldSpaceLockInput {
  readonly mode: DictationGestureMode
  readonly holding: boolean
  readonly latched?: boolean
  readonly key: string | number
}

const MAC_KEYCODE_SPACE = 49
const WIN_VK_SPACE = 0x20

/**
 * True when pressing Spacebar during an active Hold-to-Talk turn should lock hands-free mode.
 * Supports DOM key names (`'Space'`, `' '`, `'spacebar'`) as well as macOS kVK_Space (49) and Win VK_SPACE (0x20).
 */
export function isHoldSpaceLockGesture(input: HoldSpaceLockInput): boolean {
  if (input.mode !== 'hold' || !input.holding || input.latched === true) return false
  if (typeof input.key === 'number') {
    return input.key === MAC_KEYCODE_SPACE || input.key === WIN_VK_SPACE
  }
  if (input.key === ' ') return true
  const normalized = input.key.trim().toLowerCase()
  return normalized === 'space' || normalized === 'spacebar'
}
