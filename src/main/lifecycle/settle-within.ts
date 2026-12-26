/**
 * Bound a promise that may never settle (a hung load, print, or IPC).
 * A late rejection of `work` is observed so it cannot become an unhandledRejection
 * after the deadline has already won. The timer is unref'd so it cannot keep a quitting process alive.
 */
export function settleWithin<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  void work.catch(() => undefined)
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
    if (typeof timer.unref === 'function') timer.unref()
  })
  return Promise.race([work, deadline]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}
