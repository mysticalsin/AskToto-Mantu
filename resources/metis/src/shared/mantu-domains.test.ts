import { describe, expect, it } from 'vitest'
import { classifyExternalMeeting, isInternalMantuDomain, MANTU_BRAND_DOMAINS } from './mantu-domains'

describe('MANTU_BRAND_DOMAINS', () => {
  it('contains the canonical lowercase list of Mantu Group and all brand domains', () => {
    expect(MANTU_BRAND_DOMAINS).toEqual([
      'mantu.com',
      'mantu-group.com',
      'amaris.com',
      'amaris.io',
      'littlebigconnection.com',
      'pulsar.ai',
      'aigora.ai',
      'wemanity.com',
      'pictime-groupe.com',
      'pictime.com',
      'easi.net',
      'dextra.fr',
      'clevy.io',
      'wecraftapps.com',
      'future-thinking.com',
      'co-efficiency.com',
      'novencia.com',
      'solutec.fr',
      'beijaflore.com'
    ])
  })
})

describe('isInternalMantuDomain', () => {
  it('matches exact Mantu brand domains from emails or bare domains regardless of case or trailing dot', () => {
    expect(isInternalMantuDomain('tony@amaris.com')).toBe(true)
    expect(isInternalMantuDomain('ALICE@MANTU.COM.')).toBe(true)
    expect(isInternalMantuDomain('Wemanity.com')).toBe(true)
    expect(isInternalMantuDomain('beijaflore.com.')).toBe(true)
    expect(isInternalMantuDomain('ops@littlebigconnection.com')).toBe(true)
    expect(isInternalMantuDomain('lead@pulsar.ai')).toBe(true)
    expect(isInternalMantuDomain('dev@aigora.ai')).toBe(true)
  })

  it('matches subdomains of any Mantu brand domain', () => {
    expect(isInternalMantuDomain('user@fr.amaris.com')).toBe(true)
    expect(isInternalMantuDomain('mail.eu.mantu.com')).toBe(true)
    expect(isInternalMantuDomain('sub.pictime-groupe.com.')).toBe(true)
  })

  it('does not falsely match suffix-spoofed external domains', () => {
    expect(isInternalMantuDomain('fakeamaris.com')).toBe(false)
    expect(isInternalMantuDomain('user@notmantu.com')).toBe(false)
    expect(isInternalMantuDomain('alice@acme.com')).toBe(false)
  })

  it('matches extraOwnDomains and their subdomains', () => {
    expect(isInternalMantuDomain('me@customcorp.io', ['customcorp.io'])).toBe(true)
    expect(isInternalMantuDomain('team@eu.customcorp.io', ['CustomCorp.io.'])).toBe(true)
    expect(isInternalMantuDomain('client@other.io', ['customcorp.io'])).toBe(false)
  })

  it('returns false for empty or malformed inputs', () => {
    expect(isInternalMantuDomain('')).toBe(false)
    expect(isInternalMantuDomain('   ')).toBe(false)
    expect(isInternalMantuDomain('not-a-domain')).toBe(false)
    expect(isInternalMantuDomain('@')).toBe(false)
  })
})

describe('classifyExternalMeeting', () => {
  it('returns isExternal false for internal-only meetings across Mantu brands and own domains', () => {
    const res = classifyExternalMeeting(
      [
        { name: 'Tony', email: 'tony@amaris.com' },
        { name: 'Marie', email: 'marie@fr.mantu.com' },
        { name: 'Paul', email: 'paul@wemanity.com' },
        { name: 'Owner', email: 'owner@myorg.co' }
      ],
      ['myorg.co']
    )
    expect(res).toEqual({ isExternal: false, externalAttendees: [], externalDomains: [] })
  })

  it('identifies external attendees and unique lowercase external domains', () => {
    const res = classifyExternalMeeting([
      { name: 'Tony', email: 'tony@amaris.com' },
      { name: 'Alice Martin', email: 'Alice@Acme.com' },
      { name: 'Bob', email: 'bob@mail.acme.com.' },
      { name: 'Claire', email: 'claire@northwind.io' }
    ])
    expect(res.isExternal).toBe(true)
    expect(res.externalDomains).toEqual(['acme.com', 'mail.acme.com', 'northwind.io'])
    expect(res.externalAttendees).toEqual([
      { name: 'Alice Martin', email: 'alice@acme.com', domain: 'acme.com' },
      { name: 'Bob', email: 'bob@mail.acme.com', domain: 'mail.acme.com' },
      { name: 'Claire', email: 'claire@northwind.io', domain: 'northwind.io' }
    ])
  })

  it('derives a readable display name when attendee name is missing or matches email', () => {
    const res = classifyExternalMeeting([
      { email: 'jean.dupont@client.fr' },
      { name: 'sarah_lee@partner.io', email: 'sarah_lee@partner.io' }
    ])
    expect(res.isExternal).toBe(true)
    expect(res.externalAttendees).toEqual([
      { name: 'Jean Dupont', email: 'jean.dupont@client.fr', domain: 'client.fr' },
      { name: 'Sarah Lee', email: 'sarah_lee@partner.io', domain: 'partner.io' }
    ])
  })

  it('ignores missing/malformed emails, duplicate emails, and resource/noreply addresses', () => {
    const res = classifyExternalMeeting([
      { name: 'No Email' },
      { name: 'Broken', email: 'not-an-email' },
      { name: 'Room Paris', email: 'paris_123@resource.calendar.google.com' },
      { name: 'No Reply', email: 'noreply@vendor.com' },
      { name: 'No Reply 2', email: 'no-reply@vendor.com' },
      { name: 'Do Not Reply', email: 'donotreply@vendor.com' },
      { name: 'Tony', email: 'tony@amaris.com' }
    ])
    expect(res).toEqual({ isExternal: false, externalAttendees: [], externalDomains: [] })
  })

  it('deduplicates repeated external emails and handles undefined attendees', () => {
    expect(classifyExternalMeeting(undefined)).toEqual({
      isExternal: false,
      externalAttendees: [],
      externalDomains: []
    })
    const res = classifyExternalMeeting([
      { name: 'Alice', email: 'alice@acme.com' },
      { name: 'Alice', email: 'ALICE@ACME.COM' }
    ])
    expect(res.externalAttendees).toHaveLength(1)
    expect(res.externalDomains).toEqual(['acme.com'])
  })
})
