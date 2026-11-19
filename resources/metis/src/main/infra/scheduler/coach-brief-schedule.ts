/**
 * The pre-call brief's timer (FF-14: background timers live in the scheduler). Seam: it does not tick yet.
 */
export const COACH_BRIEF_TICK_MS = 60_000
export const COACH_BRIEF_LEAD_MS = 10 * 60_000

export interface CoachBriefScheduleDeps {
  enabled(): boolean
  next(nowMs: number): Promise<{ meetingKey: string; startMs: number } | null>
  onDue(meetingKey: string): void | Promise<void>
  now(): number
  /** Test seams. */
  setIntervalFn?: (handler: () => void, ms: number) => ReturnType<typeof setInterval>
  clearIntervalFn?: (handle: ReturnType<typeof setInterval>) => void
}

export function startCoachBriefSchedule(_deps: CoachBriefScheduleDeps): () => void {
  return () => undefined
}
