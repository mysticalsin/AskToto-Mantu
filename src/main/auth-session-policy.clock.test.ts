/** A clock corrected by a few minutes must not end the session; a real jump still does. */
import { describe, expect, it } from 'vitest'
import { createSignInBackoffController, expiryReasonAt, type AuthSession } from './auth-session-policy'

const NOW = Date.parse('2026-10-14T12:00:00.000Z')
const MINUTE = 60_000
const session = (at: number): AuthSession => ({ email: 'user@example.com', domain: 'example.com', tid: 't', at })

describe('session stamped slightly ahead of the clock', () => {
  it('counts as now up to ten minutes', () => {
    expect(expiryReasonAt(session(NOW + MINUTE), null, NOW)).toBeNull()
    expect(expiryReasonAt(session(NOW + 10 * MINUTE), null, NOW)).toBeNull()
  })

  it('still ends beyond ten minutes', () => {
    expect(expiryReasonAt(session(NOW + 10 * MINUTE + 1), null, NOW)).toBe('max_age')
    expect(expiryReasonAt(session(NOW + 120 * MINUTE), null, NOW)).toBe('max_age')
  })
})

describe('sign-in retry wait', () => {
  it('never exceeds 60 seconds after the clock moves back', () => {
    const controller = createSignInBackoffController()
    controller.recordSignInFailure(NOW)

    expect(controller.remainingMs(NOW - 120 * MINUTE)).toBe(MINUTE)
  })
})
