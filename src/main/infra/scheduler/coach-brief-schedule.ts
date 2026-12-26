/**
 * The pre-call brief's timer (FF-14: background timers live in the scheduler). One unref'd interval that looks once a
 * minute at the next meeting and fires `onDue` once for it when it is ten minutes away or less. Each meeting fires at
 * most once; a meeting that already started is not offered. `enabled` is asked before the calendar is, so nothing is
 * read while coaching is off. Returns a disposer.
 */
export const COACH_BRIEF_TICK_MS = 60_000
export const COACH_BRIEF_LEAD_MS = 10 * 60_000
/** Pre-call research and context warm-up runs up to 30 minutes ahead so nothing searches during the call. */
export const COACH_PREP_LEAD_MS = 30 * 60_000
const MAX_REMEMBERED = 50

export interface CoachBriefScheduleDeps {
  enabled(): boolean
  next(nowMs: number): Promise<{ meetingKey: string; startMs: number } | null>
  /** Optional silent warm-up up to 30 minutes before the meeting (and on boot if already underway). */
  onPrewarm?(meetingKey: string): void | Promise<void>
  onDue(meetingKey: string): void | Promise<void>
  now(): number
  /** Run one tick immediately when started (production uses true so boot prewarms right away). */
  runImmediate?: boolean
  /** Test seams. */
  setIntervalFn?: (handler: () => void, ms: number) => ReturnType<typeof setInterval>
  clearIntervalFn?: (handle: ReturnType<typeof setInterval>) => void
}

export function startCoachBriefSchedule(deps: CoachBriefScheduleDeps): () => void {
  const set = deps.setIntervalFn ?? setInterval
  const clear = deps.clearIntervalFn ?? clearInterval
  const prewarmed: string[] = []
  const fired: string[] = []
  let running = false
  const tick = async (): Promise<void> => {
    if (running) return
    let isEnabled = false
    try {
      isEnabled = deps.enabled()
    } catch {
      return
    }
    if (!isEnabled) return
    running = true
    try {
      const nowMs = deps.now()
      const meeting = await deps.next(nowMs)
      if (!meeting) return
      const until = meeting.startMs - nowMs
      if (deps.onPrewarm && !prewarmed.includes(meeting.meetingKey) && until <= COACH_PREP_LEAD_MS) {
        prewarmed.push(meeting.meetingKey)
        if (prewarmed.length > MAX_REMEMBERED) prewarmed.shift()
        try {
          await deps.onPrewarm(meeting.meetingKey)
        } catch {
          // A failing prewarm never stops the T-10 brief notification.
        }
      }
      if (fired.includes(meeting.meetingKey)) return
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
  if (deps.runImmediate) void tick()
  const timer = set(() => void tick(), COACH_BRIEF_TICK_MS)
  timer.unref?.()
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    clear(timer)
  }
}
