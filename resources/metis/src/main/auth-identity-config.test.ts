import { describe, expect, it } from 'vitest'
import {
  VIBEAPPS_CLIENT_ID,
  identityFromEnv,
  identityFromManaged,
  identityMeUrl,
  isVibeAppsPolicy,
  policyFromIdentity,
  usableIdentityConfig
} from './auth-identity-config'

const TENANT = '00000000-0000-4000-8000-00000000c0de'

const block = {
  url: 'https://vibeapps.example.test/run/metis',
  tenantId: TENANT.toUpperCase(),
  allowedDomain: '@Example.test'
}

describe('usableIdentityConfig', () => {
  it('normalises a complete block', () => {
    expect(usableIdentityConfig(block)).toEqual({
      url: 'https://vibeapps.example.test/run/metis/',
      tenantId: TENANT,
      allowedDomain: 'example.test'
    })
  })

  it.each([
    { url: 'http://vibeapps.example.test/run/metis/' },
    { url: 'https://user:pw@vibeapps.example.test/run/metis/' },
    { url: 'https://vibeapps.example.test/run/metis/?x=1' },
    { url: 'not a url' },
    { url: undefined },
    { tenantId: 'mantu' },
    { allowedDomain: 'not a domain' }
  ])('refuses a partial or malformed block %o', (patch) => {
    expect(usableIdentityConfig({ ...block, ...patch })).toBeNull()
  })
})

describe('identityFromEnv / identityFromManaged', () => {
  it('reads the environment', () => {
    expect(
      identityFromEnv({
        METIS_IDENTITY_URL: 'https://vibeapps.example.test/run/metis/',
        AZURE_TENANT_ID: TENANT,
        ASKTOTO_ALLOWED_DOMAIN: 'example.test'
      })?.url
    ).toBe('https://vibeapps.example.test/run/metis/')
  })

  it('is null without METIS_IDENTITY_URL, even when the Entra variables are set', () => {
    expect(identityFromEnv({ AZURE_TENANT_ID: TENANT, ASKTOTO_ALLOWED_DOMAIN: 'example.test' })).toBeNull()
  })

  it('reads the identity block of a managed document, as text or object, and survives garbage', () => {
    expect(identityFromManaged(JSON.stringify({ identity: block }))?.allowedDomain).toBe('example.test')
    expect(identityFromManaged({ identity: block })?.allowedDomain).toBe('example.test')
    expect(identityFromManaged('{not json')).toBeNull()
    expect(identityFromManaged({ azure: {} })).toBeNull()
    expect(identityFromManaged(null)).toBeNull()
  })
})

describe('policy mapping and the /api/me URL', () => {
  it('maps to a tenant + domain policy carrying the VibeApps marker', () => {
    const policy = policyFromIdentity(usableIdentityConfig(block)!)
    expect(policy).toEqual({ clientId: VIBEAPPS_CLIENT_ID, tenantId: TENANT, allowedDomain: 'example.test' })
    expect(isVibeAppsPolicy(policy)).toBe(true)
    expect(isVibeAppsPolicy({ clientId: 'real-client', tenantId: TENANT, allowedDomain: 'example.test' })).toBe(false)
    expect(isVibeAppsPolicy(null)).toBe(false)
  })

  it('asks the platform at the root of the VibeApps origin, not under the app path', () => {
    expect(identityMeUrl(usableIdentityConfig(block)!)).toBe('https://vibeapps.example.test/api/me')
  })
})
