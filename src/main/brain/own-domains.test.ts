import { describe, expect, it } from 'vitest'
import { deriveOwnDomains } from './own-domains'

describe('deriveOwnDomains', () => {
  it('returns the configured org domain and the account domain, lower-case and de-duplicated', () => {
    expect(deriveOwnDomains({ email: 'Tony@Mantu.com', domain: '@Mantu.com' })).toEqual(['mantu.com'])
    expect(deriveOwnDomains({ email: 'a@sub.mantu.com', domain: 'mantu.com' }).sort()).toEqual([
      'mantu.com',
      'sub.mantu.com'
    ])
  })

  it('never returns or keeps the address, and ignores junk', () => {
    const out = deriveOwnDomains({ email: 'secret.person@acme.io', domain: 'not a domain' })
    expect(out).toEqual(['acme.io'])
    expect(JSON.stringify(out)).not.toContain('secret')
    expect(deriveOwnDomains({})).toEqual([])
    expect(deriveOwnDomains({ email: 'no-at-sign' })).toEqual([])
  })

  it('parses multi-domain display labels and comma-separated org domain lists', () => {
    expect(deriveOwnDomains({ email: 'tony@amaris.com', domain: 'mantu.com or @amaris.com' }).sort()).toEqual([
      'amaris.com',
      'mantu.com'
    ])
    expect(deriveOwnDomains({ domain: 'mantu.com, amaris.com, lab.or.jp' }).sort()).toEqual([
      'amaris.com',
      'lab.or.jp',
      'mantu.com'
    ])
  })
})
