export const REMINDER_TTL_MS = 24 * 60 * 60 * 1000
export const AUTO_DISMISS_MS = 6000

export function shouldShowConsentReminder(
  nowMs: number,
  lastReminderAt: number,
  requireIndicator: boolean
): boolean {
  if (requireIndicator) return true
  return nowMs - lastReminderAt > REMINDER_TTL_MS
}

/** Capture stays closed until the consent banner has been acknowledged for this reminder. */
export function captureWaitsForConsent(input: {
  acknowledged: boolean
  nowMs: number
  lastReminderAt: number
  requireIndicator: boolean
}): boolean {
  if (input.acknowledged) return false
  return shouldShowConsentReminder(input.nowMs, input.lastReminderAt, input.requireIndicator)
}
