/** Pause accounting belongs to the meeting, not to a dock that can be parked and remounted. */
export interface MeetingPauseClock {
  pausedMs: number
  pausedAt: number | null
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
