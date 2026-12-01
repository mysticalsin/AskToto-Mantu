/** One cancellable wakeup that ends the wait for an auto started recording to become active.
 *  Never keeps the process alive. */
export type AutoStartDeadlineScheduler = (run: () => void, delayMs: number) => () => void

export const scheduleAutoStartDeadline: AutoStartDeadlineScheduler = (run, delayMs) => {
  const timer = setTimeout(run, Math.max(0, delayMs))
  timer.unref?.()
  return () => clearTimeout(timer)
}
