import { describe, expect, it } from 'vitest'
import {
  VIBEAPPS_CLIENT_ID,
  identityFromEnv,
  identityFromManaged,
  identityStartUrl,
  isVibeAppsPolicy,
  policyFromIdentity,
  usableIdentityConfig
} from './auth-identity-config'

const KEY = 'A'.repeat(43)
const TENANT = '00000000-0000-4000-8000-00000000c0de'

const block = {
  url: 'https://vibeapps.example.test/run/metis',
  publicKeys: [KEY],
  issuer: 'metis-identity/metis',
  tenantId: TENANT.toUpperCase(),
  allowedDomain: '@Example.test'
}

describe('usableIdentityConfig', () => {
  it('normalises a complete block', () => {
    expect(usableIdentityConfig(block)).toEqual({
      url: 'https://vibeapps.example.test/run/metis/',
      publicKeys: [KEY],
      issuer: 'metis-identity/metis',
      tenantId: TENANT,
      allowedDomain: 'example.test',
      allowUnverified: false
    })
  })

  it('accepts degraded tokens only when explicitly allowed', () => {
    expect(usableIdentityConfig({ ...block, allowUnverified: true })?.allowUnverified).toBe(true)
    expect(usableIdentityConfig({ ...block, allowUnverified: '1' })?.allowUnverified).toBe(true)
    expect(usableIdentityConfig({ ...block, allowUnverified: 'no' })?.allowUnverified).toBe(false)
  })

  it.each([
    { url: 'http://vibeapps.example.test/run/metis/' },
    { url: 'https://user:pw@vibeapps.example.test/run/metis/' },
    { url: 'https://vibeapps.example.test/run/metis/?x=1' },
    { url: 'not a url' },
    { publicKeys: [] },
    { publicKeys: ['short'] },
    { issuer: 'https://evil.example' },
    { tenantId: 'mantu' },
    { allowedDomain: 'not a domain' }
  ])('refuses a partial or malformed block %o', (patch) => {
    expect(usableIdentityConfig({ ...block, ...patch })).toBeNull()
  })
})

describe('identityFromEnv / identityFromManaged', () => {
  it('reads the environment, keys comma-separated', () => {
    const cfg = identityFromEnv({
      METIS_IDENTITY_URL: 'https://vibeapps.example.test/run/metis/',
      METIS_IDENTITY_PUBLIC_KEYS: `${KEY}, ${'B'.repeat(43)}`,
      METIS_IDENTITY_ISSUER: 'metis-identity/metis',
      AZURE_TENANT_ID: TENANT,
      ASKTOTO_ALLOWED_DOMAIN: 'example.test'
    })
    expect(cfg?.publicKeys).toEqual([KEY, 'B'.repeat(43)])
  })

  it('is null without METIS_IDENTITY_URL, even when the Entra variables are set', () => {
    expect(identityFromEnv({ AZURE_TENANT_ID: TENANT, ASKTOTO_ALLOWED_DOMAIN: 'example.test' })).toBeNull()
  })

  it('reads the identity block of a managed document, as text or object, and survives garbage', () => {
    expect(identityFromManaged(JSON.stringify({ identity: block }))?.issuer).toBe('metis-identity/metis')
    expect(identityFromManaged({ identity: block })?.issuer).toBe('metis-identity/metis')
    expect(identityFromManaged('{not json')).toBeNull()
    expect(identityFromManaged({ azure: {} })).toBeNull()
    expect(identityFromManaged(null)).toBeNull()
  })
})

describe('policy mapping and start URL', () => {
  it('maps to a tenant + domain policy carrying the VibeApps marker', () => {
    const policy = policyFromIdentity(usableIdentityConfig(block)!)
    expect(policy).toEqual({ clientId: VIBEAPPS_CLIENT_ID, tenantId: TENANT, allowedDomain: 'example.test' })
    expect(isVibeAppsPolicy(policy)).toBe(true)
    expect(isVibeAppsPolicy({ clientId: 'real-client', tenantId: TENANT, allowedDomain: 'example.test' })).toBe(false)
    expect(isVibeAppsPolicy(null)).toBe(false)
  })

  it('builds the hand-off URL under the app base path', () => {
    const cfg = usableIdentityConfig(block)!
    const url = new URL(identityStartUrl(cfg, { state: 's'.repeat(32), challenge: 'c'.repeat(43), port: 51234 }))
    expect(url.origin + url.pathname).toBe('https://vibeapps.example.test/run/metis/auth/desktop/start')
    expect(url.searchParams.get('port')).toBe('51234')
    expect(url.searchParams.get('state')).toBe('s'.repeat(32))
  })
})
