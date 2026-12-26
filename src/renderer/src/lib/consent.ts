import type { PublicSettings } from '@shared/ipc'

export const REMINDER_TTL_MS = 24 * 60 * 60 * 1000
export const AUTO_DISMISS_MS = 3000

export function shouldShowConsentReminder(nowMs: number, lastReminderAt: number, requireIndicator: boolean): boolean {
  if (requireIndicator) return true
  return nowMs - lastReminderAt > REMINDER_TTL_MS
}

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
  return { dismissed: false }
}

export function dismissConsentReminder(session: ConsentReminderSession): ConsentReminderSession {
  return session.dismissed ? session : { dismissed: true }
}

/** Every capture start clears the previous dismissal, including a start that skips the pre-capture wait. */
export function beginCaptureSession(session: ConsentReminderSession): ConsentReminderSession {
  return session.dismissed ? { dismissed: false } : session
}

/** A new pre-capture wait is one way a capture session starts. The caller must await and keep the result. */
export function beginPreCaptureWait(session: ConsentReminderSession): Promise<ConsentReminderSession> {
  return Promise.resolve(beginCaptureSession(session))
}

/** A dismissal in this session keeps the reminder closed, including a failed start, until a new pre-capture wait. */
export function consentReminderOpen(session: ConsentReminderSession, view: ConsentReminderView): boolean {
  if (view.preCapture) return true
  if (session.dismissed) return false
  if (view.failed) return shouldShowConsentReminder(view.nowMs, view.lastReminderAt, false)
  if (!view.listening && !view.requested) return false
  // Turned off stays off. The one exception is a cleared time: never shown yet, or somebody objected to a recording.
  return view.requireIndicator || view.lastReminderAt === 0
}

/** The listening reminder's part of the settings. A switch the company locked offers no way to turn it off. */
export function consentReminderSettings(
  settings:
    | Pick<PublicSettings, 'lastConsentReminderAt' | 'requireConsentIndicator' | 'managedKeys'>
    | null
    | undefined,
  patch: (change: Partial<PublicSettings>) => unknown
): {
  lastConsentReminderAt: number
  requireConsentIndicator: boolean
  onAckConsentReminder: () => void
  onTurnOffConsentReminder?: () => void
} {
  return {
    lastConsentReminderAt: settings?.lastConsentReminderAt ?? 0,
    requireConsentIndicator: settings?.requireConsentIndicator ?? false,
    onAckConsentReminder: () => void patch({ lastConsentReminderAt: Date.now() }),
    onTurnOffConsentReminder: settings?.managedKeys?.includes('requireConsentIndicator')
      ? undefined
      : () => void patch({ requireConsentIndicator: false })
  }
}

export type ConsentFocusTarget = 'cancel' | 'dialog' | 'acknowledge' | 'decline'

/** Opening focus is Cancel. A stray Enter must not land on Acknowledge. */
export function initialConsentFocus(): 'cancel' {
  return 'cancel'
}

/** Enter consents only when Acknowledge itself is focused. Cancel and the dialog do not. */
export function consentEnterAction(
  key: string,
  focus: ConsentFocusTarget
): 'acknowledge' | 'cancel' | 'decline' | 'none' {
  if (key !== 'Enter') return 'none'
  if (focus === 'acknowledge') return 'acknowledge'
  if (focus === 'decline') return 'decline'
  return 'cancel'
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
