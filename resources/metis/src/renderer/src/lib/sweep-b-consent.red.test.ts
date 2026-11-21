/**
 * Sweep B red test. CONSENT-1: capture stays closed until this meeting is acknowledged,
 * including when the daily reminder was already shown and auto-record is on.
 */
import { describe, expect, it } from 'vitest'
import { captureWaitsForConsent } from './consent'

describe('calendar autostart still waits for a click', () => {
  it('does not open capture when the 24 hour reminder was already shown', () => {
    const now = 1_700_000_000_000
    expect(
      captureWaitsForConsent({
        acknowledged: false,
        nowMs: now,
        lastReminderAt: now,
        requireIndicator: false
      })
    ).toBe(true)
  })
})
