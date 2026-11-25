/**
 * The pre-call brief's timer (FF-14: background timers live in the scheduler). One unref'd interval that looks once a
 * minute at the next meeting and fires `onDue` once for it when it is ten minutes away or less. Each meeting fires at
 * most once; a meeting that already started is not offered. `enabled` is asked before the calendar is, so nothing is
 * read while coaching is off. Returns a disposer.
 */
export const COACH_BRIEF_TICK_MS = 60_000
export const COACH_BRIEF_LEAD_MS = 10 * 60_000
const MAX_REMEMBERED = 50

export interface CoachBriefScheduleDeps {
  enabled(): boolean
  next(nowMs: number): Promise<{ meetingKey: string; startMs: number } | null>
  onDue(meetingKey: string): void | Promise<void>
  now(): number
  /** Test seams. */
  setIntervalFn?: (handler: () => void, ms: number) => ReturnType<typeof setInterval>
  clearIntervalFn?: (handle: ReturnType<typeof setInterval>) => void
}

export function startCoachBriefSchedule(deps: CoachBriefScheduleDeps): () => void {
  const set = deps.setIntervalFn ?? setInterval
  const clear = deps.clearIntervalFn ?? clearInterval
  const fired: string[] = []
  let running = false
  const tick = async (): Promise<void> => {
    if (running || !deps.enabled()) return
    running = true
    try {
      const nowMs = deps.now()
      const meeting = await deps.next(nowMs)
      if (!meeting || fired.includes(meeting.meetingKey)) return
      const until = meeting.startMs - nowMs
      if (until <= 0 || until > COACH_BRIEF_LEAD_MS) return
      fired.push(meeting.meetingKey)
      if (fired.length > MAX_REMEMBERED) fired.shift()
      await deps.onDue(meeting.meetingKey)
    } catch {
      // a failing tick never stops the next one
    } finally {
      running = false
    }
  }
  const timer = set(() => void tick(), COACH_BRIEF_TICK_MS)
  timer.unref?.()
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    clear(timer)
  }
}
