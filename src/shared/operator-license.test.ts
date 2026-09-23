import { describe, expect, it } from 'vitest'
import {
  generateOperatorLicense,
  isOperatorLicenseKey,
  OPERATOR_LICENSE_MAX,
  parseLicenseId,
  parseOperatorLicense,
  parseOperatorLicenseDays,
  verifyOperatorLicense
} from './operator-license'

const SECRET = 'operator-ingest-test-secret'

describe('operator license token', () => {
  it('generates a pasteable METIS-OP-1 token under 200 chars', async () => {
    const minted = await generateOperatorLicense(SECRET, { days: 30, now: 1_725_000_000_000, jti: 'aabbccddeeff0011' })
    expect(minted.token.length).toBeLessThanOrEqual(OPERATOR_LICENSE_MAX)
    expect(isOperatorLicenseKey(minted.token)).toBe(true)
    expect(parseOperatorLicense(minted.token)?.jti).toBe('aabbccddeeff0011')
    expect(minted.days).toBe(30)
    const ok = await verifyOperatorLicense(SECRET, minted.token, 1_725_000_000_000)
    expect(ok).toEqual({ ok: true, claims: minted.claims })
  })

  it('rejects expiry, wrong secret, and bad days', async () => {
    const minted = await generateOperatorLicense(SECRET, { days: 1, now: 1_725_000_000_000, jti: '1122334455667788' })
    expect(await verifyOperatorLicense(SECRET, minted.token, minted.claims.exp * 1000)).toEqual({
      ok: false,
      error: 'expired'
    })
    expect(await verifyOperatorLicense('other-secret', minted.token, 1_725_000_000_000)).toEqual({
      ok: false,
      error: 'invalid'
    })
    expect(parseOperatorLicenseDays(0)).toBeNull()
    expect(parseOperatorLicenseDays(366)).toBeNull()
    expect(parseLicenseId('aabbccddeeff0011')).toBe('aabbccddeeff0011')
    expect(parseLicenseId('not-a-jti')).toBeNull()
  })

  it('mints a signed V2 lifetime token without weakening V1 expiry', async () => {
    const now = 1_725_000_000_000
    const minted = await generateOperatorLicense(SECRET, { duration: 'lifetime', now, jti: '0123456789abcdef' })
    expect(minted.token).toMatch(/^METIS-OP-2\.0123456789abcdef\.1725000000\.0\./)
    expect(minted.claims.exp).toBe(0)
    expect(isOperatorLicenseKey(minted.token)).toBe(true)
    expect(await verifyOperatorLicense(SECRET, minted.token, now + 40 * 365 * 86_400_000)).toEqual({ ok: true, claims: minted.claims })
    const forged = minted.token.replace('METIS-OP-2', 'METIS-OP-1')
    expect(await verifyOperatorLicense(SECRET, forged, now)).toEqual({ ok: false, error: 'invalid' })
    expect(parseOperatorLicense('METIS-OP-1.0123456789abcdef.1725000000.0.' + minted.token.split('.').at(-1))).toBeNull()
  })
})
