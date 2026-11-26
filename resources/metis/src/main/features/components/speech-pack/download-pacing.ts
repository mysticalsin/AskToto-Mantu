/**
 * download-pacing.ts — a byte-rate limiter for one transfer (LS-2).
 *
 * The automatic on-device backup downloads at low priority so it never competes with a meeting or with onboarding.
 * `createPacer` is pure: it is given a clock and returns, for each batch of bytes just written, how long the
 * transfer should pause so the average rate stays at or under the cap. Explicit installs pass no cap.
 */
export type Pacer = (bytes: number) => number

const WINDOW_MS = 1_000

/** A pacer for `maxBytesPerSecond`, or null when the value means "unlimited" (absent, non-finite or not positive). */
export function createPacer(maxBytesPerSecond: number | undefined, now: () => number): Pacer | null {
  if (maxBytesPerSecond === undefined || !Number.isFinite(maxBytesPerSecond) || maxBytesPerSecond <= 0) return null
  let windowStart = now()
  let windowBytes = 0
  return (bytes) => {
    const t = now()
    if (t - windowStart >= WINDOW_MS) {
      windowStart = t
      windowBytes = 0
    }
    windowBytes += bytes
    return Math.max(0, windowStart + (windowBytes / maxBytesPerSecond) * 1000 - t)
  }
}
