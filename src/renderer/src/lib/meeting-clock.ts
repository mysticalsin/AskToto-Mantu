import { storedMeetingDurationMs } from '@shared/meeting-length'

/** Pause accounting belongs to the meeting, not to a dock that can be parked and remounted. */
export interface MeetingPauseClock {
  pausedMs: number
  pausedAt: number | null
  /** The Stop click. Saves happen later (drain, recap, retries), and none of that time is meeting. */
  endedAt?: number
}

export function freshMeetingPauseClock(): MeetingPauseClock {
  return { pausedMs: 0, pausedAt: null }
}

export function setMeetingPaused(clock: MeetingPauseClock, paused: boolean, now: number): MeetingPauseClock {
  if (!Number.isFinite(now)) return clock
  const safePausedMs = Number.isFinite(clock.pausedMs) && clock.pausedMs >= 0 ? clock.pausedMs : 0
  if (paused) return clock.pausedAt === null ? { pausedMs: safePausedMs, pausedAt: now } : clock
  if (clock.pausedAt === null || !Number.isFinite(clock.pausedAt)) {
    return { pausedMs: safePausedMs, pausedAt: null }
  }
  return { pausedMs: safePausedMs + Math.max(0, now - clock.pausedAt), pausedAt: null }
}

/** Start to Stop without the pauses. `clock` is null when the meeting being saved is no longer the one it timed. */
export function savedLengthMs(
  clock: MeetingPauseClock | null,
  startedAt: number,
  lines: readonly { t: number }[],
  now: number
): number {
  if (!clock || !startedAt) return storedMeetingDurationMs(startedAt, lines, now)
  const end = clock.endedAt ?? now
  const paused = clock.pausedMs + (clock.pausedAt ? Math.max(0, end - clock.pausedAt) : 0)
  return Math.max(0, end - startedAt - paused)
}

/** The length Review shows between Stop and reopening the meeting from disk; undefined before a Stop. */
export function stoppedLengthMs(clock: MeetingPauseClock, startedAt: number): number | undefined {
  return clock.endedAt && startedAt ? savedLengthMs(clock, startedAt, [], clock.endedAt) : undefined
}
