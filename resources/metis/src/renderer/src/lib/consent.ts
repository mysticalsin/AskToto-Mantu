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

/**
 * Capture stays closed until this meeting is acknowledged. The 24 hour reminder is only a nag
 * for a later manual click; it does not open the microphone on its own.
 */
export function captureWaitsForConsent(input: {
  acknowledged: boolean
  nowMs: number
  lastReminderAt: number
  requireIndicator: boolean
}): boolean {
  void input.nowMs
  void input.lastReminderAt
  void input.requireIndicator
  return input.acknowledged === false
}
