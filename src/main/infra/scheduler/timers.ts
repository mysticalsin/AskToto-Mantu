/**
 * Shared scheduler-owned timer primitives (FF-14).
 *
 * Background timers default to unref() so they never keep the Electron process
 * alive during shutdown. Pass `{ keepAlive: true }` (or use the referenced
 * helpers) only when work must remain active until explicitly stopped.
 */

export type TimerDisposer = () => void
export type DelayScheduler = (run: () => void, delayMs: number) => TimerDisposer

export interface TimerOptions {
  /** Keep the Node event loop alive while this timer is pending. Default: false (unref'd). */
  keepAlive?: boolean
}

/** Schedule a one-shot timer. Unref'd by default so it never holds the process open. */
export function scheduleTimeout(run: () => void, delayMs: number, options?: TimerOptions): TimerDisposer {
  const timer = setTimeout(run, Math.max(0, delayMs))
  if (!options?.keepAlive) timer.unref?.()
  return () => clearTimeout(timer)
}

/** Schedule a referenced one-shot timer that stays alive until cancelled or fired. */
export function scheduleReferencedTimeout(run: () => void, delayMs: number): TimerDisposer {
  return scheduleTimeout(run, delayMs, { keepAlive: true })
}

/** Start a repeating interval. Unref'd by default so it never holds the process open. */
export function startInterval(run: () => void, everyMs: number, options?: TimerOptions): TimerDisposer {
  const timer = setInterval(run, everyMs)
  if (!options?.keepAlive) timer.unref?.()
  return () => clearInterval(timer)
}

/** Start a referenced repeating interval that stays alive until explicitly stopped. */
export function startReferencedInterval(run: () => void, everyMs: number): TimerDisposer {
  return startInterval(run, everyMs, { keepAlive: true })
}

/** Unref'd Promise delay for paced background loops that must not run back to back. */
export function pace(delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, delayMs))
    timer.unref?.()
  })
}
