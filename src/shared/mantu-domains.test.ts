import { describe, expect, it } from 'vitest'
import { classifyExternalMeeting, isInternalMantuDomain, MANTU_BRAND_DOMAINS } from './mantu-domains'

describe('MANTU_BRAND_DOMAINS', () => {
  it('contains only the verified official Mantu Group and brand domains from mantu.com/brands', () => {
    expect(MANTU_BRAND_DOMAINS).toEqual([
      'mantu.com',
      'amaris.com',
      'littlebigconnection.com',
      'portalia.fr',
      'elevenvms.com',
      'b-a-w.com',
      'valuement.com',
      'sollan.com',
      'wemean.com',
      'arneo.io',
      'novelab.io',
      'revibe-events.com'
    ])
  })
})

describe('isInternalMantuDomain', () => {
  it('matches exact official Mantu brand domains from emails or bare domains regardless of case or trailing dot', () => {
    expect(isInternalMantuDomain('tony@amaris.com')).toBe(true)
    expect(isInternalMantuDomain('ALICE@MANTU.COM.')).toBe(true)
    expect(isInternalMantuDomain('ops@littlebigconnection.com')).toBe(true)
    expect(isInternalMantuDomain('consultant@portalia.fr')).toBe(true)
    expect(isInternalMantuDomain('team@elevenvms.com')).toBe(true)
    expect(isInternalMantuDomain('lead@b-a-w.com')).toBe(true)
    expect(isInternalMantuDomain('analyst@valuement.com')).toBe(true)
    expect(isInternalMantuDomain('pm@sollan.com')).toBe(true)
    expect(isInternalMantuDomain('partner@wemean.com')).toBe(true)
    expect(isInternalMantuDomain('creative@arneo.io')).toBe(true)
    expect(isInternalMantuDomain('xr@novelab.io')).toBe(true)
    expect(isInternalMantuDomain('events@revibe-events.com.')).toBe(true)
  })

  it('matches subdomains of Mantu brand domains including Agence Mantu and Valuement', () => {
    expect(isInternalMantuDomain('user@fr.amaris.com')).toBe(true)
    expect(isInternalMantuDomain('studio@agence.mantu.com')).toBe(true)
    expect(isInternalMantuDomain('contact@valuement.mantu.com.')).toBe(true)
  })

  it('treats non-Mantu consultancies and suffix-spoofed domains as external', () => {
    expect(isInternalMantuDomain('fakeamaris.com')).toBe(false)
    expect(isInternalMantuDomain('user@notmantu.com')).toBe(false)
    expect(isInternalMantuDomain('alice@acme.com')).toBe(false)
    expect(isInternalMantuDomain('consultant@wemanity.com')).toBe(false)
    expect(isInternalMantuDomain('dev@solutec.fr')).toBe(false)
    expect(isInternalMantuDomain('it@beijaflore.com')).toBe(false)
    expect(isInternalMantuDomain('lead@novencia.com')).toBe(false)
    expect(isInternalMantuDomain('ops@easi.net')).toBe(false)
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
        { name: 'Marie', email: 'marie@agence.mantu.com' },
        { name: 'Paul', email: 'paul@littlebigconnection.com' },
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
