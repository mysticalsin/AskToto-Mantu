import { describe, expect, it } from 'vitest'
import { INTEL_MIN_CONFIDENCE } from '@shared/live-coach/company-intel'
import { resolveCompany } from './resolve'

const base = { title: 'Weekly sync', attendeeDomains: [], ownDomains: ['mantu.com'], participantNames: [], mentions: [] }

describe('resolveCompany', () => {
  it('resolves from the one external attendee domain, and the title corroborates it', () => {
    const r = resolveCompany({ ...base, title: 'Acme Corp x Mantu: discovery', attendeeDomains: ['ann@acme.com', 'bob@mantu.com'] })
    expect(r).toMatchObject({ name: 'Acme', domain: 'acme.com', country: null })
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9)
  })

  it('never takes the owner org, a public mail provider or a subdomain of the owner as the company', () => {
    expect(resolveCompany({ ...base, attendeeDomains: ['a@mantu.com', 'b@mail.mantu.com', 'c@gmail.com', 'd@outlook.fr'] })).toBeNull()
  })

  it('reads a country from the domain ending and a multi-part ending correctly', () => {
    expect(resolveCompany({ ...base, attendeeDomains: ['x@lesechos.fr'], title: 'Les Echos intro' })).toMatchObject({ domain: 'lesechos.fr', country: 'FR' })
    expect(resolveCompany({ ...base, attendeeDomains: ['x@legal-general.co.uk'], title: 'Legal General intro' })).toMatchObject({
      name: 'Legal General',
      domain: 'legal-general.co.uk',
      country: 'GB'
    })
  })

  it('a single external domain without a title match is still enough, at lower confidence', () => {
    const r = resolveCompany({ ...base, title: 'Catch up', attendeeDomains: ['x@globex.com'] })
    expect(r?.name).toBe('Globex')
    expect(r!.confidence).toBeGreaterThanOrEqual(INTEL_MIN_CONFIDENCE)
    expect(r!.confidence).toBeLessThan(0.9)
  })

  it('two external domains with no title match is unclear: no lookup', () => {
    expect(resolveCompany({ ...base, title: 'Catch up', attendeeDomains: ['x@globex.com', 'y@initech.com'] })).toBeNull()
  })

  it('two external domains: the title picks one', () => {
    expect(resolveCompany({ ...base, title: 'Initech renewal', attendeeDomains: ['x@globex.com', 'y@initech.com'] })?.name).toBe('Initech')
  })

  it('the more frequent external domain wins when the title is silent', () => {
    const r = resolveCompany({ ...base, title: 'Catch up', attendeeDomains: ['a@globex.com', 'b@globex.com', 'c@globex.com', 'y@initech.com'] })
    expect(r?.name).toBe('Globex')
  })

  it('a title alone, or a transcript mention alone, is too weak to look anything up', () => {
    expect(resolveCompany({ ...base, title: 'Intro call with Hooli' })).toBeNull()
    expect(resolveCompany({ ...base, mentions: ['Hooli Inc'] })).toBeNull()
  })

  it('a title name and the same name heard in the call together are enough', () => {
    const r = resolveCompany({ ...base, title: 'Intro call with Hooli Inc', mentions: ['Hooli Inc'] })
    expect(r?.name).toBe('Hooli Inc')
    expect(r!.confidence).toBeGreaterThanOrEqual(INTEL_MIN_CONFIDENCE)
  })

  it('a participant is a person, never the company', () => {
    expect(resolveCompany({ ...base, title: 'Call with Ann Lee', participantNames: ['Ann Lee'], mentions: ['Ann Lee'] })).toBeNull()
  })

  it('reads an explicit exchange ticker in the title', () => {
    const r = resolveCompany({ ...base, title: 'Microsoft (NASDAQ: MSFT) review', attendeeDomains: ['x@microsoft.com'] })
    expect(r).toMatchObject({ name: 'Microsoft', domain: 'microsoft.com', ticker: 'MSFT' })
  })

  it('output holds only name, domain, country, ticker and confidence', () => {
    const r = resolveCompany({ ...base, title: 'Acme x Mantu', attendeeDomains: ['ann@acme.com'] })
    expect(Object.keys(r!).sort()).toEqual(['confidence', 'country', 'domain', 'name', 'ticker'])
  })
})
