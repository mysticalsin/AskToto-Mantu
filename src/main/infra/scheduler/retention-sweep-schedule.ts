/**
 * The brain retention sweep's timer (FF-14: background timers live in the scheduler). One chained, unref'd timer:
 * a first run a few minutes after start-up (so launch is not slowed), then every six hours, and sooner while a run
 * reports more waiting work than its batch allows. A run that throws is logged by the caller and the chain goes on.
 * Returns a disposer that stops the chain, including a run already waiting on its timer.
 */
export const RETENTION_SWEEP_FIRST_RUN_MS = 5 * 60_000
export const RETENTION_SWEEP_INTERVAL_MS = 6 * 60 * 60_000
export const RETENTION_SWEEP_CONTINUE_MS = 60_000

export interface RetentionSweepScheduleOptions {
  /** Test seams. */
  setTimeoutFn?: (handler: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimeoutFn?: (handle: ReturnType<typeof setTimeout>) => void
}

export function startRetentionSweepSchedule(
  run: () => Promise<{ more: boolean }>,
  options: RetentionSweepScheduleOptions = {}
): { stop: () => void; runSoon: () => void } {
  const set = options.setTimeoutFn ?? setTimeout
  const clear = options.clearTimeoutFn ?? clearTimeout
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  let running = false

  const arm = (ms: number): void => {
    if (stopped) return
    if (timer) clear(timer)
    timer = set(tick, ms)
    timer.unref?.()
  }
  const tick = (): void => {
    timer = null
    if (stopped || running) return
    running = true
    run()
      .then((r) => arm(r.more ? RETENTION_SWEEP_CONTINUE_MS : RETENTION_SWEEP_INTERVAL_MS))
      .catch(() => arm(RETENTION_SWEEP_INTERVAL_MS))
      .finally(() => {
        running = false
      })
  }
  arm(RETENTION_SWEEP_FIRST_RUN_MS)
  return {
    stop: () => {
      stopped = true
      if (timer) clear(timer)
      timer = null
    },
    // A policy change should not wait for the next interval: run on the next turn (never concurrently with a run).
    runSoon: () => arm(0)
  }
}
