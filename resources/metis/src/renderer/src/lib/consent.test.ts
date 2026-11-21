import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { REMINDER_TTL_MS, captureWaitsForConsent, shouldShowConsentReminder } from './consent'

describe('shouldShowConsentReminder', () => {
  it('shows when no reminder has ever been acknowledged', () => {
    expect(shouldShowConsentReminder(Date.now(), 0, false)).toBe(true)
  })

  it('shows when the last reminder is older than 24 hours', () => {
    const now = 1_700_000_000_000
    const stale = now - REMINDER_TTL_MS - 1
    expect(shouldShowConsentReminder(now, stale, false)).toBe(true)
  })

  it('does not show when the last reminder is within 24 hours', () => {
    const now = 1_700_000_000_000
    const recent = now - REMINDER_TTL_MS + 1
    expect(shouldShowConsentReminder(now, recent, false)).toBe(false)
  })

  it('holds capture until the consent banner is acknowledged', () => {
    const now = 1_700_000_000_000
    expect(
      captureWaitsForConsent({ acknowledged: false, nowMs: now, lastReminderAt: 0, requireIndicator: false })
    ).toBe(true)
    expect(captureWaitsForConsent({ acknowledged: true, nowMs: now, lastReminderAt: 0, requireIndicator: false })).toBe(
      false
    )
    expect(
      captureWaitsForConsent({
        acknowledged: false,
        nowMs: now,
        lastReminderAt: now,
        requireIndicator: false
      })
    ).toBe(false)
    expect(
      captureWaitsForConsent({ acknowledged: false, nowMs: now, lastReminderAt: now, requireIndicator: true })
    ).toBe(true)
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8')
    const start = app.slice(app.indexOf('const startListen = useCallback'))
    expect(start.indexOf('captureWaitsForConsent')).toBeGreaterThan(-1)
    expect(start.indexOf('captureWaitsForConsent')).toBeLessThan(start.indexOf('listen.start'))
  })

  it('always shows when enterprise requireIndicator is true', () => {
    const now = 1_700_000_000_000
    expect(shouldShowConsentReminder(now, now, true)).toBe(true)
    expect(shouldShowConsentReminder(now, 0, true)).toBe(true)
  })
})
