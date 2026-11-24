/**
 * Host pin (METIS-CONNECTOR-HOST-PINNING-P2-1). The pin is read from CONNECTOR_CATALOG.
 * These cases fail until the guard exists and the outbound calls use it.
 */
import { describe, expect, it, vi } from 'vitest'
import { CONNECTOR_CATALOG, getConnectorCatalogEntry } from './catalog'
import { catalogAllows, describePin, dynamicsScopeAllowed } from './host-pin'
import { probeConnection } from './probe'
import { exchangeAuthorizationCode } from './oauth'

const ZOHO = [
  'accounts.zoho.com',
  'accounts.zoho.eu',
  'accounts.zoho.in',
  'accounts.zoho.com.au',
  'accounts.zoho.jp',
  'accounts.zoho.com.cn',
  'accounts.zohocloud.ca'
] as const

describe('pin derived from the catalog', () => {
  it('zoho equals the catalog allowlist and does not add accounts.zoho.sa', () => {
    const pin = describePin('zoho')
    expect(pin).toEqual({ mode: 'pinned', exact: [...ZOHO], suffix: [] })
    expect(CONNECTOR_CATALOG.zoho.oauth?.tenantField?.allowedValues).toEqual([...ZOHO])
    expect(catalogAllows('zoho', 'https://accounts.zoho.sa/oauth/v2/token')).toBe(false)
    expect(catalogAllows('zoho', 'https://accounts.zoho.eu/oauth/v2/auth')).toBe(true)
  })

  it('salesforce is the my.salesforce.com suffix, not the whole salesforce.com zone', () => {
    const pin = describePin('salesforce')
    expect(pin.mode).toBe('pinned')
    if (pin.mode === 'pinned') {
      expect(pin.suffix).toContain('my.salesforce.com')
      expect(pin.suffix).not.toContain('salesforce.com')
      expect(pin.exact).not.toContain('login.salesforce.com')
    }
    expect(catalogAllows('salesforce', 'https://acme.my.salesforce.com/services/oauth2/token')).toBe(true)
    expect(catalogAllows('salesforce', 'https://acme--dev.sandbox.my.salesforce.com/services/oauth2/token')).toBe(true)
    expect(catalogAllows('salesforce', 'https://login.salesforce.com/services/oauth2/token')).toBe(false)
    expect(catalogAllows('salesforce', 'https://acme.salesforce.com/services/oauth2/token')).toBe(false)
  })

  it('hubspot is the exact probe host and an off-pin host is refused', () => {
    expect(describePin('hubspot')).toEqual({ mode: 'pinned', exact: ['api.hubapi.com'], suffix: [] })
    expect(catalogAllows('hubspot', 'https://api.hubapi.com/account-info/v3/details')).toBe(true)
    expect(catalogAllows('hubspot', 'https://evil.example/account-info/v3/details')).toBe(false)
    expect(catalogAllows('hubspot', 'https://api.hubapi.com.evil.test/x')).toBe(false)
  })

  it('a documented suffix is allowed and a lookalike is not', () => {
    expect(catalogAllows('jira', 'https://acme.atlassian.net/rest/api/3/myself')).toBe(true)
    expect(catalogAllows('jira', 'https://evilatlassian.net/rest/api/3/myself')).toBe(false)
    expect(catalogAllows('jira', 'https://atlassian.net.evil.test/rest/api/3/myself')).toBe(false)
    expect(catalogAllows('pipedrive', 'https://acme.pipedrive.com/api/v2/deals')).toBe(true)
    expect(catalogAllows('zendesk', 'https://acme.zendesk.com/api/v2/users/me.json')).toBe(true)
    expect(catalogAllows('freshdesk', 'https://acme.freshdesk.com/api/v2/agents/me')).toBe(true)
  })

  it('IDN lookalikes are refused after conversion to ASCII', () => {
    expect(catalogAllows('hubspot', 'https://аpi.hubapi.com/x')).toBe(false)
  })

  it('userinfo is refused, including the %2f@ trick', () => {
    expect(catalogAllows('hubspot', 'https://user:pw@api.hubapi.com/x')).toBe(false)
    expect(catalogAllows('hubspot', 'https://user@api.hubapi.com/x')).toBe(false)
    expect(catalogAllows('hubspot', 'https://api.hubapi.com%2f@evil.example/x')).toBe(false)
    expect(catalogAllows('hubspot', 'https://evil.example%2f@api.hubapi.com/x')).toBe(false)
  })

  it('a trailing dot is stripped and uppercase is folded before the match', () => {
    expect(catalogAllows('hubspot', 'https://api.hubapi.com./account-info/v3/details')).toBe(true)
    expect(catalogAllows('hubspot', 'https://API.HUBAPI.COM/account-info/v3/details')).toBe(true)
    expect(catalogAllows('jira', 'https://acme.atlassian.net./rest/api/3/myself')).toBe(true)
    expect(catalogAllows('hubspot', 'https://evil.example./x')).toBe(false)
  })

  it('refuses IP literals, a non-default port, and a backslash in the authority', () => {
    expect(catalogAllows('hubspot', 'https://1.2.3.4/x')).toBe(false)
    expect(catalogAllows('hubspot', 'https://[::1]/x')).toBe(false)
    expect(catalogAllows('hubspot', 'https://api.hubapi.com:8443/x')).toBe(false)
    expect(catalogAllows('hubspot', 'https://api.hubapi.com\\@evil.example/x')).toBe(false)
    expect(catalogAllows('hubspot', 'http://api.hubapi.com/x')).toBe(false)
  })

  it('customer-host connectors are not pinned to a vendor host', () => {
    for (const kind of ['plane', 'gitlab', 'custom-mcp', 'custom-rest'] as const) {
      expect(describePin(kind)).toEqual({ mode: 'customer' })
      expect(catalogAllows(kind, 'https://gitlab.example.com/api/v4/user')).toBe(true)
      expect(catalogAllows(kind, 'https://plane.example.com/api/v1/workspaces')).toBe(true)
    }
  })

  it('dynamics org URL and scope host share one listed suffix, and an unknown crmN is refused', () => {
    const pin = describePin('dynamics365')
    expect(pin.mode).toBe('pinned')
    if (pin.mode === 'pinned') {
      expect(pin.exact).toContain('login.microsoftonline.com')
      expect(pin.suffix).toContain('crm4.dynamics.com')
      expect(pin.suffix).toContain('crm.dynamics.com')
      expect(pin.suffix).not.toContain('crm10.dynamics.com')
      expect(pin.suffix).not.toContain('dynamics.com')
    }
    const org = 'https://acme.crm4.dynamics.com'
    expect(dynamicsScopeAllowed(org, 'https://acme.crm4.dynamics.com/.default')).toBe(true)
    expect(dynamicsScopeAllowed(org, 'https://other.crm4.dynamics.com/.default')).toBe(false)
    expect(dynamicsScopeAllowed('https://acme.crm10.dynamics.com', 'https://acme.crm10.dynamics.com/.default')).toBe(
      false
    )
    expect(catalogAllows('dynamics365', 'https://login.microsoftonline.com/tenant/oauth2/v2.0/token')).toBe(true)
    expect(catalogAllows('dynamics365', 'https://login.microsoftonline.com.evil.test/tenant/oauth2/v2.0/token')).toBe(
      false
    )
  })

  it('a Workers redirect is a typed refusal, not a network error', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.redirect === 'error') {
        throw new TypeError('Request with a redirect mode of error received a redirect')
      }
      expect(init?.redirect).toBe('manual')
      expect(init?.cache === 'no-store' || init?.cache === 'no-cache').toBe(true)
      return new Response(null, { status: 302, headers: { location: 'https://evil.example/' } })
    })
    const entry = getConnectorCatalogEntry('hubspot')!
    const result = await probeConnection(
      entry,
      { credential: 'token', config: {} },
      { fetch: fetchImpl as unknown as typeof fetch }
    )
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('redirect')
    expect(fetchImpl).toHaveBeenCalled()
  })

  it('an opaque Workers redirect is the same typed refusal', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.redirect === 'error') throw new TypeError('redirect mode error')
      const opaque = new Response(null)
      Object.defineProperty(opaque, 'type', { value: 'opaqueredirect' })
      Object.defineProperty(opaque, 'status', { value: 0 })
      return opaque
    })
    const entry = getConnectorCatalogEntry('hubspot')!
    const result = await probeConnection(
      entry,
      { credential: 'token', config: {} },
      { fetch: fetchImpl as unknown as typeof fetch }
    )
    expect(result.error?.code).toBe('redirect')
  })

  it('classifies an opaque redirect by type when status is not 0 or 3xx', async () => {
    // Status 0 is already a redirect on its own. This double uses status 200 so that
    // check does not fire, and it is not a 3xx. Only res.type === 'opaqueredirect' can refuse it.
    let statusReads = 0
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.redirect === 'error') throw new TypeError('redirect mode error')
      return {
        type: 'opaqueredirect',
        get status() {
          statusReads += 1
          return 200
        },
        headers: new Headers(),
        text: async () => 'body-secret',
        body: null
      }
    })
    const entry = getConnectorCatalogEntry('hubspot')!
    const result = await probeConnection(
      entry,
      { credential: 'token', config: {} },
      { fetch: fetchImpl as unknown as typeof fetch }
    )
    expect(result.error?.code).toBe('redirect')
    expect(statusReads).toBe(0)
    expect(JSON.stringify(result)).not.toContain('body-secret')
  })

  it('a token exchange to an off-pin host does not call fetch', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    const entry = getConnectorCatalogEntry('zoho')!
    const result = await exchangeAuthorizationCode(
      entry,
      { dataCenter: 'evil.example' },
      { code: 'c', redirectUri: 'https://operator.example/callback' },
      { clientId: 'id', clientSecret: 'secret' },
      { fetch: fetchImpl as unknown as typeof fetch }
    )
    expect(result.ok).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
