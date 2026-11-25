/** One cancellable wakeup for the warm CLI session (idle expiry, reset grace). Never keeps the process alive. */
export type WarmTimer = (run: () => void, delayMs: number) => () => void

export const scheduleWarmTimer: WarmTimer = (run, delayMs) => {
  const timer = setTimeout(run, Math.max(0, delayMs))
  timer.unref?.()
  return () => clearTimeout(timer)
}
