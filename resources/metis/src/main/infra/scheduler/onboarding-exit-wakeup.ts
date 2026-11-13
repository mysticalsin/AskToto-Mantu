/** One wakeup for the completed-onboarding exit fallback (FF-14). Never keeps the process alive. */
export type OnboardingExitWakeupScheduler = (run: () => void, delayMs: number) => ReturnType<typeof setTimeout>

export const scheduleOnboardingExitWakeup: OnboardingExitWakeupScheduler = (run, delayMs) => {
  const timer = setTimeout(run, delayMs)
  timer.unref?.()
  return timer
}
