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
