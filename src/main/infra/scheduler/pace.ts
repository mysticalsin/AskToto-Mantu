/**
 * A scheduler-owned pause (FF-14) for work that must not run back to back, such as the second-pass backfill that walks
 * old meetings one by one. The timer is unref'd, so a pause never keeps the app alive.
 */
export function pace(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, ms))
    timer.unref?.()
  })
}
