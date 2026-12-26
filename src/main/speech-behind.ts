/** Watches live decodes: when they take over half as long as the speech in them, the transcript is falling behind. */
import { LIVE_MAX_REAL_TIME_FACTOR } from '@shared/speech-model-choice'

const RECENT = 6
const SLOW_NEEDED = 4
/** Before any meeting has started (dictation), a longer silence than this between two decodes starts afresh. */
const NEW_MEETING_GAP_MS = 2 * 60_000

export function createFallBehindWatch(now: () => number = Date.now) {
  let meeting = 0
  let lastAt = Number.NEGATIVE_INFINITY
  let slow: boolean[] = []
  let seen = 0
  let behind = false
  let startedAt: number | null = null
  const fresh = (): void => {
    meeting += 1
    slow = []
    seen = 0
    behind = false
  }
  return {
    /** A quiet stretch inside one meeting is still that meeting. */
    meetingStarted(at: number): void {
      if (at === startedAt) return
      startedAt = at
      fresh()
    },
    note(samples: number, tookMs: number): void {
      const at = now()
      if (startedAt === null && at - lastAt > NEW_MEETING_GAP_MS) fresh()
      lastAt = at
      // The first decode of a meeting loads the model.
      if (seen++ === 0) return
      slow = [...slow, tookMs / (samples / 16) > LIVE_MAX_REAL_TIME_FACTOR].slice(-RECENT)
      behind ||= slow.filter(Boolean).length >= SLOW_NEEDED
    },
    read: () => ({ meeting, behind })
  }
}

export const meetingPace = createFallBehindWatch()

/** Runs a decode and, for a live one, notes how long it took, waiting included. */
export async function timedDecode<T>(
  priority: 'live' | 'dictation',
  samples: number,
  run: () => Promise<T>
): Promise<T> {
  const started = Date.now()
  const result = await run()
  if (priority === 'live') meetingPace.note(samples, Date.now() - started)
  return result
}
