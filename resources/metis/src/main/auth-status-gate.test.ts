import { describe, expect, it, vi } from 'vitest'
import { authStatusForSender } from './auth-status-gate'

describe('auth status from a window that is not main', () => {
  it('returns signed out and does not read the session', () => {
    const status = vi.fn(() => ({ signedIn: true, configured: true, enforced: true, email: 'a@b.c' }))
    expect(authStatusForSender(false, status)).toEqual({ signedIn: false, configured: false, enforced: false })
    expect(status).not.toHaveBeenCalled()
  })

  it('reads the session when the sender is the main window', () => {
    const live = { signedIn: true, configured: true, enforced: false, email: 'a@b.c' }
    expect(authStatusForSender(true, () => live)).toBe(live)
  })
})
