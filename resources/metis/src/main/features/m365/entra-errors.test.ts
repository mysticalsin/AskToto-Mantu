import { describe, expect, it } from 'vitest'
import { classifyEntraError } from './entra-errors'

describe('classifyEntraError', () => {
  it.each([
    ['AADSTS65001: The user or administrator has not consented', 'needs_admin_consent'],
    ['AADSTS90094: admin consent required', 'needs_admin_consent'],
    ['AADSTS65004: user declined', 'user_declined'],
    ['AADSTS50076: mfa', 'mfa_required'],
    ['AADSTS50079: mfa enrol', 'mfa_required'],
    ['AADSTS53000: blocked', 'blocked_by_conditional_access'],
    ['AADSTS53001: blocked', 'blocked_by_conditional_access'],
    ['AADSTS53003: blocked', 'blocked_by_conditional_access'],
    ['AADSTS700016: application not found', 'app_not_in_tenant'],
    ['AADSTS700082: refresh token expired', 'expired'],
    ['AADSTS50173: grant expired', 'expired'],
    ['AADSTS99999: whatever', 'transient'],
    ['socket hang up', 'transient']
  ])('%s -> %s', (text, kind) => {
    expect(classifyEntraError(new Error(text)).kind).toBe(kind)
  })

  it('maps invalid_grant to expired', () => {
    expect(classifyEntraError({ errorCode: 'invalid_grant' }).kind).toBe('expired')
  })

  it('a specific AADSTS code wins over an accompanying invalid_grant', () => {
    expect(classifyEntraError({ errorCode: 'invalid_grant', errorMessage: 'AADSTS65001: x' }).kind).toBe(
      'needs_admin_consent'
    )
  })

  it('reads codes from strings and msal-style objects', () => {
    expect(classifyEntraError('AADSTS65004').kind).toBe('user_declined')
    expect(classifyEntraError({ subError: 'x', errorMessage: 'AADSTS50076' }).kind).toBe('mfa_required')
  })

  it('does not match a code that is only a prefix of a longer one', () => {
    expect(classifyEntraError('AADSTS650011').kind).toBe('transient')
  })

  it('keeps no raw error text', () => {
    const secret = 'eyJfake.token.value user@example.invalid'
    const out = classifyEntraError(new Error(`AADSTS65001 ${secret}`))
    expect(JSON.stringify(out)).not.toContain('eyJ')
    expect(JSON.stringify(out)).not.toContain('example.invalid')
    expect(Object.keys(out).sort()).toEqual(['code', 'kind'])
  })

  it('handles non-error input', () => {
    expect(classifyEntraError(undefined).kind).toBe('transient')
    expect(classifyEntraError(null).kind).toBe('transient')
    expect(classifyEntraError(42).kind).toBe('transient')
  })
})
