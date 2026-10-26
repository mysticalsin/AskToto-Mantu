import { describe, expect, it } from 'vitest'
import {
  FALLBACK_ELIGIBLE_CODES,
  FALLBACK_NEVER_CODES,
  fallbackEligible,
  isFallbackEligibleCode
} from './speech-route-fallback'

const ready = { backupReady: true, localAllowed: true } as const

describe('fallbackEligible', () => {
  it.each(FALLBACK_ELIGIBLE_CODES)('%s is eligible at start and mid-meeting when the backup is ready', (code) => {
    expect(fallbackEligible({ code, phase: 'start', ...ready })).toBe(true)
    expect(fallbackEligible({ code, phase: 'mid', ...ready })).toBe(true)
  })

  it('lists exactly the planned eligible codes', () => {
    expect([...FALLBACK_ELIGIBLE_CODES].sort()).toEqual(
      ['AUTH', 'CLOSED', 'DISABLED', 'NOT_CONFIGURED', 'NOT_READY', 'QUEUE_LIMIT', 'TIMEOUT', 'TRANSPORT'].sort()
    )
  })

  it.each([
    'CONSENT',
    'POLICY',
    'ORDER',
    'STALE',
    'INVALID_REQUEST',
    'QUEUE_STALE',
    'CLOSURE_UNCONFIRMED'
  ])('%s is never eligible, even with a ready backup', (code) => {
    expect(FALLBACK_NEVER_CODES).toContain(code)
    expect(fallbackEligible({ code, phase: 'start', ...ready })).toBe(false)
    expect(fallbackEligible({ code, phase: 'mid', ...ready })).toBe(false)
  })

  it('the eligible and never-eligible lists do not overlap', () => {
    for (const code of FALLBACK_NEVER_CODES) expect(isFallbackEligibleCode(code)).toBe(false)
  })

  it.each(FALLBACK_ELIGIBLE_CODES)('%s is not eligible while the backup is not ready', (code) => {
    expect(fallbackEligible({ code, phase: 'start', backupReady: false, localAllowed: true })).toBe(false)
    expect(fallbackEligible({ code, phase: 'mid', backupReady: false, localAllowed: true })).toBe(false)
  })

  it.each(FALLBACK_ELIGIBLE_CODES)('%s is not eligible under CLOUD_ONLY or a blocked local pack', (code) => {
    expect(fallbackEligible({ code, phase: 'start', backupReady: true, localAllowed: false })).toBe(false)
    expect(fallbackEligible({ code, phase: 'mid', backupReady: true, localAllowed: false })).toBe(false)
  })

  it('refuses an unknown, empty or missing code and an unknown phase', () => {
    expect(fallbackEligible({ code: 'SOMETHING_NEW', phase: 'mid', ...ready })).toBe(false)
    expect(fallbackEligible({ code: '', phase: 'mid', ...ready })).toBe(false)
    expect(fallbackEligible({ code: null, phase: 'mid', ...ready })).toBe(false)
    expect(fallbackEligible({ code: undefined, phase: 'start', ...ready })).toBe(false)
    expect(fallbackEligible({ code: 'TRANSPORT', phase: 'later' as 'mid', ...ready })).toBe(false)
  })
})
