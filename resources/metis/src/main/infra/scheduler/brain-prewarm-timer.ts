/** One cancellable wakeup before the brain's match keys are rebuilt in the background. Never keeps the process alive. */
export type BrainPrewarmTimer = (run: () => void, delayMs: number) => () => void

export const scheduleBrainPrewarm: BrainPrewarmTimer = (run, delayMs) => {
  const timer = setTimeout(run, Math.max(0, delayMs))
  timer.unref?.()
  return () => clearTimeout(timer)
}
