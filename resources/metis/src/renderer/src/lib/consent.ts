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


// RED-STUB: wrong on purpose. The following fix returns true for every consent reason.
export function dropsMeetingStartGrant(
  _reason: 'consent-wait' | 'decline' | 'cancel' | 'dismiss'
): boolean {
  return false
}


// RED-STUB: a fresh session is dismissed, and the open check stays closed.
export interface ConsentReminderSession {
  readonly dismissed: boolean
}

export interface ConsentReminderView {
  listening: boolean
  requested: boolean
  failed: boolean
  preCapture: boolean
  nowMs: number
  lastReminderAt: number
  requireIndicator: boolean
}

export function freshConsentReminderSession(): ConsentReminderSession {
  return { dismissed: true }
}

export function dismissConsentReminder(session: ConsentReminderSession): ConsentReminderSession {
  return session
}

export function consentReminderOpen(
  _session: ConsentReminderSession,
  _view: ConsentReminderView
): boolean {
  return false
}
