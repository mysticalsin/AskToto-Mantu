import { describe, expect, it } from 'vitest'
import { usableAzureConfig } from './auth-config'
import {
  allowedDomainLabel,
  allowedDomainList,
  emailOnAllowedDomain,
  expiryReasonAt,
  matchAllowedDomain
} from './auth-session-policy'

const GUID = 'ce57ebe3-0000-4000-8000-000000000000'
const LIST = 'mantu.com, @Amaris.com'

describe('allowed e-mail domains (list)', () => {
  it('accepts every listed domain and nothing else', () => {
    expect(allowedDomainList(LIST)).toEqual(['mantu.com', 'amaris.com'])
    expect(matchAllowedDomain('a.b@AMARIS.com', LIST)).toBe('amaris.com')
    expect(matchAllowedDomain('a.b@mantu.com', LIST)).toBe('mantu.com')
    expect(emailOnAllowedDomain('a.b@gmail.com', LIST)).toBe(false)
    expect(emailOnAllowedDomain('a.b@evilamaris.com', LIST)).toBe(false)
    expect(emailOnAllowedDomain('a.b@mantu.com', 'mantu.com')).toBe(true)
  })

  it('keeps a list config usable and labels it', () => {
    expect(usableAzureConfig({ clientId: 'abc', tenantId: GUID, allowedDomain: LIST })).not.toBeNull()
    expect(usableAzureConfig({ clientId: 'abc', tenantId: GUID, allowedDomain: ' , ' })).toBeNull()
    expect(usableAzureConfig({ clientId: 'abc', tenantId: GUID, allowedDomain: 'mantu.com,bad domain' })).toBeNull()
    expect(allowedDomainLabel(LIST)).toBe('mantu.com or @amaris.com')
  })

  it('keeps a session whose domain is still listed', () => {
    const cfg = { clientId: 'abc', tenantId: GUID, allowedDomain: LIST }
    const now = Date.now()
    const session = { email: 'a@amaris.com', domain: 'amaris.com', tid: GUID, at: now }
    expect(expiryReasonAt(session, cfg, now)).toBeNull()
    expect(expiryReasonAt({ ...session, domain: 'other.com' }, cfg, now)).toBe('domain')
  })
})
