export const REMINDER_TTL_MS = 24 * 60 * 60 * 1000
export const AUTO_DISMISS_MS = 6000

export function shouldShowConsentReminder(nowMs: number, lastReminderAt: number, requireIndicator: boolean): boolean {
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

/** Shown before capture opens. It must not claim that recording has already started. */
export const PRE_CAPTURE_CONSENT_TITLE = 'Consent before recording'
export const PRE_CAPTURE_CONSENT_BODY =
  'You are about to record other participants. Continue only if everyone has consented.'

export const CONSENT_PHASES = ['idle', 'awaitingConsent', 'acknowledged', 'declined', 'cancelled'] as const
export type ConsentPhase = (typeof CONSENT_PHASES)[number]
export const CONSENT_SIGNALS = ['request', 'acknowledge', 'decline', 'cancel', 'dismiss', 'timer'] as const
export type ConsentSignal = (typeof CONSENT_SIGNALS)[number]

/**
 * Capture starts only from an explicit acknowledge. The auto-dismiss timer and a dismiss
 * leave the wait in place. Decline and cancel abort it.
 */
export function nextConsentPhase(phase: ConsentPhase, signal: ConsentSignal): ConsentPhase {
  if (phase === 'idle' && signal === 'request') return 'awaitingConsent'
  if (phase !== 'awaitingConsent') return phase
  if (signal === 'acknowledge') return 'acknowledged'
  if (signal === 'decline') return 'declined'
  if (signal === 'cancel') return 'cancelled'
  return 'awaitingConsent'
}

export function consentStartsCapture(phase: ConsentPhase): boolean {
  return phase === 'acknowledged'
}

export function consentAbortsPending(phase: ConsentPhase): boolean {
  return phase === 'declined' || phase === 'cancelled'
}

/** The Start click's grant must not survive the consent wait, a decline, a cancel, or a dismiss. */
export function dropsMeetingStartGrant(reason: 'consent-wait' | 'decline' | 'cancel' | 'dismiss'): boolean {
  return reason === 'consent-wait' || reason === 'decline' || reason === 'cancel' || reason === 'dismiss'
}

/** The release uses whatever settings are current, and falls back only when that read is empty. */
export function settingsAtConsentRelease<T>(readLatest: () => T | null | undefined, captured: T): T {
  const latest = readLatest()
  return latest ?? captured
}
