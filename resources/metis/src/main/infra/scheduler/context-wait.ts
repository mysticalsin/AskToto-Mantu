/** One cancellable wakeup that ends the wait on an ask's context lookups. Never keeps the process alive. */
export type ContextWaitScheduler = (run: () => void, delayMs: number) => () => void

export const scheduleContextWait: ContextWaitScheduler = (run, delayMs) => {
  const timer = setTimeout(run, Math.max(0, delayMs))
  timer.unref?.()
  return () => clearTimeout(timer)
}
