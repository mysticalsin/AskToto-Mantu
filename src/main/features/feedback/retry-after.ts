/** A 429 hint is never immediate and never longer than an hour. Anything else is not a hint. */
export const FEEDBACK_RETRY_AFTER_MIN_MS = 1_000
export const FEEDBACK_RETRY_AFTER_MAX_MS = 60 * 60 * 1_000

export function clampRetryAfterMs(value: unknown): number | undefined {
  if (typeof value !== 'number' || Number.isNaN(value)) return undefined
  if (value === Number.POSITIVE_INFINITY) return FEEDBACK_RETRY_AFTER_MAX_MS
  if (!Number.isFinite(value) || value < 0) return undefined
  return Math.min(FEEDBACK_RETRY_AFTER_MAX_MS, Math.max(FEEDBACK_RETRY_AFTER_MIN_MS, value))
}
