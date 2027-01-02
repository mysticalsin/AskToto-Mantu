import { readFileSync } from 'node:fs'
import { readModuleSource } from '../../../test-helpers/module-source'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  InfrastructureError,
  withInfraRetry
} from '../../../main/features/components/speech-pack/packaged-verifier-harness'
import {
  REMINDER_TTL_MS,
  consentEnterAction,
  consentReminderOpen,
  consentReminderSettings,
  consentStartsCapture,
  beginCaptureSession,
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

  it('stays away once turned off, and comes back once after an objection cleared the time', () => {
    const off = view({ requireIndicator: false, lastReminderAt: 1, nowMs: REMINDER_TTL_MS * 30 })
    expect(consentReminderOpen(freshConsentReminderSession(), off)).toBe(false)
    expect(consentReminderOpen(freshConsentReminderSession(), { ...off, lastReminderAt: 0 })).toBe(true)
  })

  it('offers no way to turn it off when the company locked the switch', () => {
    const changes: unknown[] = []
    const settings = { lastConsentReminderAt: 5, requireConsentIndicator: true, managedKeys: [] as string[] }
    consentReminderSettings(settings, (change) => changes.push(change)).onTurnOffConsentReminder?.()
    expect(changes).toEqual([{ requireConsentIndicator: false }])
    const locked = { ...settings, managedKeys: ['requireConsentIndicator'] }
    expect(consentReminderSettings(locked, () => undefined).onTurnOffConsentReminder).toBeUndefined()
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

  it('shows the required indicator again on the next capture after a new pre-capture wait', async () => {
    const required = view({ requireIndicator: true, listening: true, preCapture: false, requested: false })
    let session = freshConsentReminderSession()
    expect(consentReminderOpen(session, required)).toBe(true)
    session = dismissConsentReminder(session)
    expect(consentReminderOpen(session, required)).toBe(false)
    session = await beginPreCaptureWait(session)
    expect(
      consentReminderOpen(
        session,
        view({ requireIndicator: true, listening: false, requested: true, preCapture: true })
      )
    ).toBe(true)
    expect(consentReminderOpen(session, required)).toBe(true)
    session = dismissConsentReminder(session)
    expect(consentReminderOpen(session, required)).toBe(false)
  })

  it('leaves the reminder hidden when the pre-capture reset is discarded or not awaited', async () => {
    const dismissed = dismissConsentReminder(freshConsentReminderSession())
    const required = view({ requireIndicator: true })
    const pending = beginPreCaptureWait(dismissed)
    expect(pending).toBeInstanceOf(Promise)
    expect(consentReminderOpen(dismissed, required)).toBe(false)
    void pending
    await Promise.resolve()
    expect(consentReminderOpen(dismissed, required)).toBe(false)
    const kept = await pending
    expect(consentReminderOpen(kept, required)).toBe(true)
  })

  it('shows the listening indicator immediately after consent, with no extra pre-capture frame', () => {
    const afterConsent = beginCaptureSession(dismissConsentReminder(freshConsentReminderSession()))
    expect(
      consentReminderOpen(
        afterConsent,
        view({ listening: true, requested: false, preCapture: false, requireIndicator: true })
      )
    ).toBe(true)
  })

  it('opens Speech settings rather than Identity from the failed reminder', () => {
    const root = join(__dirname, '../../../..')
    const overlay = readFileSync(join(root, 'src/renderer/src/components/OverlayToasts.tsx'), 'utf8')
    const at = overlay.indexOf('onOpenSettings=')
    expect(overlay.slice(at, at + 60)).toContain('onOpenSpeechSettings')
    expect(overlay.slice(at, at + 60)).not.toContain('onOpenShortcuts')
    const parts = ['AppGates', 'useOverlayChrome', 'useGlobalHotkeys', 'BarContainer']
    const app = parts
      .map((name) => readModuleSource(__dirname, `../features/bar/${name}`).text)
      .concat(readModuleSource(__dirname, '../App').text)
      .join('\n')
    expect(app).toContain("onOpenSpeechSettings={() => openSettings('audio')}")
  })

  it('hides a failed reminder after a remount when the saved time is still fresh', () => {
    const now = 10_000
    expect(
      consentReminderOpen(
        freshConsentReminderSession(),
        view({
          listening: false,
          failed: true,
          requested: false,
          preCapture: false,
          requireIndicator: true,
          lastReminderAt: now,
          nowMs: now
        })
      )
    ).toBe(false)
  })

  it('keeps the boundary between a fresh session and a dismissed one', () => {
    expect(consentReminderOpen(freshConsentReminderSession(), view({ lastReminderAt: 0 }))).toBe(true)
    expect(
      consentReminderOpen(dismissConsentReminder(freshConsentReminderSession()), view({ lastReminderAt: 0 }))
    ).toBe(false)
    expect(
      consentReminderOpen(
        freshConsentReminderSession(),
        view({ listening: false, lastReminderAt: 5_000, nowMs: 5_000 })
      )
    ).toBe(false)
  })
})
