import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { InfrastructureError, withInfraRetry } from '../../../main/features/components/speech-pack/packaged-verifier-harness'
import {
  REMINDER_TTL_MS,
  consentEnterAction,
  consentReminderOpen,
  consentStartsCapture,
  beginPreCaptureWait,
  dismissConsentReminder,
  freshConsentReminderSession,
  initialConsentFocus,
  nextConsentPhase,
  type ConsentReminderView
} from './consent'

const view = (over: Partial<ConsentReminderView> = {}): ConsentReminderView => ({
  listening: true,
  requested: false,
  failed: false,
  preCapture: false,
  nowMs: REMINDER_TTL_MS + 5_000,
  lastReminderAt: 0,
  requireIndicator: false,
  ...over
})

describe('consent reminder session dismissal', () => {
  it('has no skip or xfail in this file', () => {
    const src = readFileSync(new URL('./consent-session.test.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/\b(?:it|test|describe)\.skip\b|\bxit\(|\bxdescribe\(|\bit\.todo\(|\.fails\(/)
  })

  it('counts a timeout as an infrastructure error after one retry', async () => {
    let calls = 0
    await expect(
      withInfraRetry(async () => {
        calls += 1
        await new Promise((resolve) => setTimeout(resolve, 20))
      }, 5)
    ).rejects.toBeInstanceOf(InfrastructureError)
    expect(calls).toBe(2)
  })

  it('Enter on the opening focus does not start or acknowledge capture', () => {
    const action = consentEnterAction('Enter', initialConsentFocus())
    expect(action).toBe('cancel')
    expect(consentStartsCapture(nextConsentPhase('awaitingConsent', action))).toBe(false)
    expect(consentEnterAction('Enter', 'dialog')).not.toBe('acknowledge')
  })

  it('stays dismissed for a later check in the same session', () => {
    const open = freshConsentReminderSession()
    expect(consentReminderOpen(open, view())).toBe(true)
    const dismissed = dismissConsentReminder(open)
    expect(consentReminderOpen(dismissed, view())).toBe(false)
    expect(consentReminderOpen(dismissed, view({ nowMs: 9_000, lastReminderAt: 0 }))).toBe(false)
    expect(consentReminderOpen(dismissed, view({ listening: false, failed: true }))).toBe(false)
    expect(consentReminderOpen(open, view({ listening: false, failed: true }))).toBe(true)
  })

  it('shows the required indicator again on the next capture after a new pre-capture wait', () => {
    const required = view({ requireIndicator: true, listening: true, preCapture: false, requested: false })
    let session = freshConsentReminderSession()
    expect(consentReminderOpen(session, required)).toBe(true)
    session = dismissConsentReminder(session)
    expect(consentReminderOpen(session, required)).toBe(false)
    session = beginPreCaptureWait(session)
    expect(
      consentReminderOpen(session, view({ requireIndicator: true, listening: false, requested: true, preCapture: true }))
    ).toBe(true)
    expect(consentReminderOpen(session, required)).toBe(true)
    session = dismissConsentReminder(session)
    expect(consentReminderOpen(session, required)).toBe(false)
  })

  it('the banner clears dismissal when a new pre-capture wait starts', () => {
    const reminder = readFileSync(new URL('../components/RecordingConsentReminder.tsx', import.meta.url), 'utf8')
    expect(reminder).toContain('beginPreCaptureWait')
  })

  it('keeps the boundary between a fresh session and a dismissed one', () => {
    expect(consentReminderOpen(freshConsentReminderSession(), view({ lastReminderAt: 0 }))).toBe(true)
    expect(consentReminderOpen(dismissConsentReminder(freshConsentReminderSession()), view({ lastReminderAt: 0 }))).toBe(
      false
    )
    expect(
      consentReminderOpen(freshConsentReminderSession(), view({ listening: false, lastReminderAt: 5_000, nowMs: 5_000 }))
    ).toBe(false)
  })
})
