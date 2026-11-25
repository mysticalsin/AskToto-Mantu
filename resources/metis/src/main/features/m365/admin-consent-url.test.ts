import { describe, expect, it } from 'vitest'
import { adminConsentUrl } from './admin-consent-url'

const TENANT = '11111111-2222-3333-4444-555555555555'
const CLIENT = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const REDIRECT = 'http://127.0.0.1:49152/consent'

describe('adminConsentUrl', () => {
  it('builds the v2.0 adminconsent url', () => {
    const url = new URL(
      adminConsentUrl({
        tenant: TENANT,
        clientId: CLIENT,
        scopes: ['Mail.Read', 'Files.Read'],
        redirectUri: REDIRECT
      })
    )
    expect(url.origin).toBe('https://login.microsoftonline.com')
    expect(url.pathname).toBe(`/${TENANT}/v2.0/adminconsent`)
    expect(url.searchParams.get('client_id')).toBe(CLIENT)
    expect(url.searchParams.get('scope')).toBe('Mail.Read Files.Read')
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT)
  })

  it('accepts the http://localhost redirect the loopback now uses, and still refuses other http hosts', () => {
    const base = { tenant: TENANT, clientId: CLIENT, scopes: ['Mail.Read'] }
    expect(() => adminConsentUrl({ ...base, redirectUri: 'http://localhost:49152' })).not.toThrow()
    expect(() => adminConsentUrl({ ...base, redirectUri: 'http://evil.example:49152' })).toThrow('invalid redirect_uri')
  })

  it.each([
    'common',
    'organizations',
    'contoso.onmicrosoft.com',
    '',
    `${TENANT}/x`,
    '../x'
  ])('refuses non-GUID tenant %s', (tenant) => {
    expect(() => adminConsentUrl({ tenant, clientId: CLIENT, scopes: ['Mail.Read'], redirectUri: REDIRECT })).toThrow()
  })

  it('refuses non-GUID client', () => {
    expect(() =>
      adminConsentUrl({ tenant: TENANT, clientId: 'not-a-guid', scopes: ['Mail.Read'], redirectUri: REDIRECT })
    ).toThrow()
  })

  it('refuses forbidden scopes', () => {
    for (const s of ['Sites.Read.All', 'Files.Read.All', '.default', 'Mail.ReadWrite']) {
      expect(() => adminConsentUrl({ tenant: TENANT, clientId: CLIENT, scopes: [s], redirectUri: REDIRECT })).toThrow()
    }
  })

  it('refuses empty scopes and bad redirect uris', () => {
    expect(() => adminConsentUrl({ tenant: TENANT, clientId: CLIENT, scopes: [], redirectUri: REDIRECT })).toThrow()
    for (const r of ['javascript:alert(1)', 'not a url', 'http://evil.example/cb', 'https://u:p@x.example/cb']) {
      expect(() =>
        adminConsentUrl({ tenant: TENANT, clientId: CLIENT, scopes: ['Mail.Read'], redirectUri: r })
      ).toThrow()
    }
  })
})
