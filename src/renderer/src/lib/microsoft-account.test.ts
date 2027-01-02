import { describe, expect, it } from 'vitest'
import {
  MICROSOFT_SIGN_IN_NOT_CONFIGURED,
  beginMicrosoftSignInAttempt,
  cancelMicrosoftSignInAttempt,
  entraSignInKind,
  idleMicrosoftSignInAttempt,
  microsoftAccountFromStatus,
  microsoftSignInErrorLine,
  settleMicrosoftSignInAttempt,
  thrownSignInResult
} from './microsoft-account'

const signedOut = { configured: true, signedIn: false, enforced: false, domain: 'example.invalid' }

describe('microsoftAccountFromStatus', () => {
  it('has no account until a status exists', () => {
    expect(microsoftAccountFromStatus(null)).toBeNull()
  })

  it('hides the account when Microsoft sign-in is not set up and nobody is signed in', () => {
    expect(microsoftAccountFromStatus({ configured: false, signedIn: false, enforced: false })).toMatchObject({
      visible: false,
      signedIn: false,
      email: ''
    })
  })

  it('shows one snapshot for a configured, enforced, or already signed-in seat', () => {
    expect(microsoftAccountFromStatus(signedOut)).toMatchObject({
      visible: true,
      signedIn: false,
      email: '',
      domain: 'example.invalid'
    })
    expect(microsoftAccountFromStatus({ configured: false, signedIn: false, enforced: true })).toMatchObject({
      visible: true,
      signedIn: false
    })
    expect(
      microsoftAccountFromStatus({
        configured: false,
        signedIn: true,
        email: 'person@example.invalid',
        domain: 'example.invalid'
      })
    ).toMatchObject({ visible: true, signedIn: true, email: 'person@example.invalid' })
  })

  it('drops a malformed email or domain instead of rendering it', () => {
    const status = { configured: true, signedIn: true, email: 12, domain: { host: 'nope' } }
    expect(microsoftAccountFromStatus(status as never)).toMatchObject({ email: '', domain: '', signedIn: true })
  })
})

describe('entraSignInKind', () => {
  it('stays hidden when Microsoft sign-in is not configured', () => {
    expect(entraSignInKind(null)).toBe('hidden')
    expect(entraSignInKind({ configured: false, signedIn: false, enforced: false })).toBe('hidden')
  })

  it('asks for Microsoft first when sign-in is configured or enforced and the seat is signed out', () => {
    expect(entraSignInKind({ configured: true, signedIn: false })).toBe('needed')
    expect(entraSignInKind({ configured: false, signedIn: false, enforced: true })).toBe('needed')
  })

  it('reports the same signed-in seat once Microsoft has an account', () => {
    expect(entraSignInKind({ configured: true, signedIn: true })).toBe('done')
    expect(entraSignInKind({ configured: false, signedIn: true, enforced: false })).toBe('done')
  })
})

describe('microsoftSignInErrorLine', () => {
  it('keeps the organization and domain sentences the sign-in wall already shows', () => {
    expect(microsoftSignInErrorLine('That account is outside your organization.', undefined)).toBe(
      "That account isn't part of your organization. Pick your organization work account in the browser."
    )
    expect(microsoftSignInErrorLine('That account is outside your organization.', undefined)).not.toContain('your your')
    expect(microsoftSignInErrorLine('That account is outside your organization.', 'example.invalid')).toBe(
      "That account isn't part of @example.invalid. Pick your @example.invalid work account in the browser."
    )
    expect(microsoftSignInErrorLine('Use your @example.invalid account.', 'example.invalid')).toBe(
      'Use your @example.invalid account.'
    )
  })

  it('cancelled sign-in stays a cancellation, including access_denied', () => {
    const line = 'Sign-in was cancelled before it finished. Click to try again.'
    expect(microsoftSignInErrorLine('Sign-in was cancelled.', undefined)).toBe(line)
    expect(microsoftSignInErrorLine('access_denied', undefined)).toBe(line)
    expect(microsoftSignInErrorLine('no authorization code', undefined)).toBe(line)
  })

  it('revoked consent is not reported as a cancellation', () => {
    const line = 'Microsoft consent is missing or was revoked. Sign in again to grant it.'
    expect(microsoftSignInErrorLine('AADSTS65001', undefined)).toBe(line)
    expect(microsoftSignInErrorLine('consent_required', undefined)).toBe(line)
    expect(microsoftSignInErrorLine('The user revoked consent', undefined)).toBe(line)
    expect(microsoftSignInErrorLine('access_denied', undefined)).not.toBe(line)
  })

  it('offline at first run is a connection error and not a successful sign-in', () => {
    const line = 'Could not reach Microsoft. Check your connection and try again.'
    expect(microsoftSignInErrorLine('offline', undefined)).toBe(line)
    expect(microsoftSignInErrorLine('getaddrinfo ENOTFOUND login.microsoftonline.com', undefined)).toBe(line)
    expect(microsoftSignInErrorLine('Failed to fetch', undefined)).toBe(line)
    expect(microsoftSignInErrorLine('network_error', undefined)).toBe(line)
  })

  it('keeps timeout, invalid state, and already-in-progress text actionable', () => {
    expect(microsoftSignInErrorLine('Sign-in timed out.', undefined)).toBe(
      'The sign-in window timed out or was closed. Click to try again.'
    )
    expect(microsoftSignInErrorLine('invalid state', undefined)).toBe(
      "Sign-in couldn't be verified for security. Try again."
    )
    expect(microsoftSignInErrorLine('A sign-in is already in progress.', undefined)).toBe(
      'A sign-in is already in progress.'
    )
    expect(microsoftSignInErrorLine('', undefined)).toBe('Sign-in failed.')
  })

  it('names Settings → Meetings for a device that is not configured, not a new account tab', () => {
    expect(MICROSOFT_SIGN_IN_NOT_CONFIGURED).toContain('Settings → Meetings')
    expect(MICROSOFT_SIGN_IN_NOT_CONFIGURED).not.toContain('Settings → Account')
  })
})

describe('Microsoft sign-in attempt', () => {
  it('a late result from a cancelled attempt does not replace the attempt that replaced it', () => {
    const started = beginMicrosoftSignInAttempt(idleMicrosoftSignInAttempt())
    expect(started).toEqual({ id: 1, busy: true, error: null })
    const cancelled = cancelMicrosoftSignInAttempt(started)
    expect(cancelled).toEqual({ id: 2, busy: false, error: null })
    expect(
      settleMicrosoftSignInAttempt(cancelled, started.id, { ok: false, error: 'Sign-in timed out.' }, undefined)
    ).toBeNull()
    expect(
      settleMicrosoftSignInAttempt(cancelled, cancelled.id, { ok: false, error: 'offline' }, 'example.invalid')
    ).toEqual({
      id: 2,
      busy: false,
      error: 'Could not reach Microsoft. Check your connection and try again.'
    })
  })

  it('a configured short-circuit is a failure, and a real success clears the error', () => {
    const started = beginMicrosoftSignInAttempt(idleMicrosoftSignInAttempt())
    expect(settleMicrosoftSignInAttempt(started, 1, { ok: true, configured: false }, undefined)).toEqual({
      id: 1,
      busy: false,
      error: MICROSOFT_SIGN_IN_NOT_CONFIGURED
    })
    expect(settleMicrosoftSignInAttempt(started, 1, { ok: true, email: 'stale@example.invalid' }, undefined)).toEqual({
      id: 1,
      busy: false,
      error: null
    })
  })

  it('a thrown sign-in becomes a failed result and does not sign the seat in', () => {
    expect(thrownSignInResult(new Error('offline'))).toEqual({ ok: false, configured: true, error: 'offline' })
    expect(thrownSignInResult('nope')).toEqual({ ok: false, configured: true, error: 'Sign-in failed.' })
  })
})
