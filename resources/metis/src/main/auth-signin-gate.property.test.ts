import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { emailOnAllowedDomain, selfServeResetAllowed, ssoBootstrapDecision, tenantMatches } from './auth-session-policy'

const LABEL = fc.string({
  unit: fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')),
  minLength: 1,
  maxLength: 12
})

describe('INV-36 sign-in tenant and domain gate', () => {
  it('INV-36 fast-check email domain anchor, including mixed case', () => {
    expect(emailOnAllowedDomain('user@evil.com', 'example.com')).toBe(false)
    expect(emailOnAllowedDomain('user@example.com.evil.com', 'example.com')).toBe(false)
    expect(emailOnAllowedDomain('user@evil.example.com', 'example.com')).toBe(false)
    expect(emailOnAllowedDomain('user@example.com', 'example.com')).toBe(true)
    fc.assert(
      fc.property(LABEL, LABEL, LABEL, fc.boolean(), fc.boolean(), (local, left, right, emailUpper, domainUpper) => {
        const domain = `${left}.${right}`
        const email = `${local}@${domain}`
        const shownEmail = emailUpper ? email.toUpperCase() : email
        const shownDomain = domainUpper ? domain.toUpperCase() : domain
        expect(emailOnAllowedDomain(shownEmail, shownDomain)).toBe(true)
        expect(emailOnAllowedDomain(`${local}@evil.com`, domain)).toBe(domain === 'evil.com')
        expect(emailOnAllowedDomain(`${local}@not${domain}`, domain)).toBe(false)
        expect(emailOnAllowedDomain(`${local}@${left}.${domain}`, domain)).toBe(false)
        expect(emailOnAllowedDomain(local, domain)).toBe(false)
        expect(emailOnAllowedDomain('', domain)).toBe(false)
      }),
      { seed: 36, numRuns: 200 }
    )
  })

  it('INV-36 malformed addresses fail closed and tenant compare folds case', () => {
    expect(emailOnAllowedDomain(null as unknown as string, 'example.com')).toBe(false)
    expect(emailOnAllowedDomain('user@example.com', null as unknown as string)).toBe(false)
    expect(emailOnAllowedDomain('user@example.com', '')).toBe(false)
    expect(emailOnAllowedDomain('user@', '')).toBe(false)
    expect(emailOnAllowedDomain('@', '')).toBe(false)
    fc.assert(
      fc.property(fc.string(), (email) => {
        expect(emailOnAllowedDomain(email, '')).toBe(false)
      }),
      { seed: 36, numRuns: 200 }
    )
    const guid = '00000000-0000-4000-8000-00000000c0de'
    fc.assert(
      fc.property(fc.uuid(), fc.boolean(), (id, upper) => {
        const shown = upper ? id.toUpperCase() : id
        expect(tenantMatches(id, shown)).toBe(true)
        expect(tenantMatches(` ${shown} `, id)).toBe(true)
        expect(tenantMatches(id, `${id.slice(0, -1)}0`)).toBe(id.endsWith('0'))
      }),
      { seed: 36, numRuns: 200 }
    )
    expect(tenantMatches(guid, guid.toUpperCase())).toBe(true)
    expect(() => tenantMatches(1 as unknown as string, guid)).not.toThrow()
    expect(tenantMatches(1 as unknown as string, guid)).toBe(false)
    expect(tenantMatches(guid, null as unknown as string)).toBe(false)
    fc.assert(
      fc.property(fc.anything(), fc.anything(), (tid, configured) => {
        if (typeof tid === 'string' && typeof configured === 'string') return
        expect(() => tenantMatches(tid as string, configured as string)).not.toThrow()
        expect(tenantMatches(tid as string, configured as string)).toBe(false)
      }),
      { seed: 36, numRuns: 100 }
    )
  })
})

describe('sign-in wall bug classes', () => {
  it('bug class MQA-107 reset gates checked to bound 32', () => {
    const flags = [false, true]
    for (const hasSession of flags) {
      for (const enforced of flags) {
        for (const adminManaged of flags) {
          for (const sticky of flags) {
            for (const hasSelfServeFields of flags) {
              const facts = { hasSession, enforced, adminManaged, sticky, hasSelfServeFields }
              const blocked = hasSession || enforced || adminManaged || sticky
              expect(selfServeResetAllowed(facts)).toBe(!blocked && hasSelfServeFields)
            }
          }
        }
      }
    }
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (hasSession, enforced, adminManaged, sticky, hasSelfServeFields) => {
          const blocked = hasSession || enforced || adminManaged || sticky
          expect(
            selfServeResetAllowed({ hasSession, enforced, adminManaged, sticky, hasSelfServeFields })
          ).toBe(!blocked && hasSelfServeFields)
        }
      ),
      { seed: 107, numRuns: 200 }
    )
  })

  it('bug class MQA-066 bootstrap checked to bound 8', () => {
    for (const hasSession of [false, true]) {
      for (const enforced of [false, true]) {
        for (const sticky of [false, true]) {
          expect(ssoBootstrapDecision({ hasSession, enforced, sticky })).toBe(!hasSession && enforced && !sticky)
        }
      }
    }
  })

})
