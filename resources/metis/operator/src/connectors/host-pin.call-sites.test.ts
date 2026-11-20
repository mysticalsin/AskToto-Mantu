/**
 * One behavior per pin call site. Removing that guard makes its test fail.
 */
import { describe, expect, it, vi } from 'vitest'
import * as hostPin from './host-pin'
import { getConnectorCatalogEntry, type ConnectorCatalogEntry } from './catalog'
import { refreshOAuthToken, type OAuthTokenPayload } from './oauth'
import { probeConnection } from './probe'
import { handleRequest, type Env } from '../index'
import { encryptVault } from '../crypto'
import { mintGatewayToken } from './gateway-token'
import { memoryStore, type IntegrationRow, type OperatorStore, type SeatRow } from '../store'
import {
  TEST_ADMIN_EMAILS,
  TEST_INGEST_SECRET,
  TEST_PROMPT_KEY,
  TEST_ROOT_SECRET,
  TEST_VAULT_KEY,
  testPurposeKey
} from '../test-fixtures'

const NOW = 1_725_000_000_000
const DEVICE = 'device-a-0001'
const ORIGIN = 'https://operator.test'

function env(overrides: Record<string, unknown> = {}): Env {
  return {
    OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET,
    OPERATOR_ROOT_SECRET: TEST_ROOT_SECRET,
    OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
    ADMIN_EMAILS: TEST_ADMIN_EMAILS,
    OPERATOR_SKILL_PRIVATE_KEY: 'unused',
    OPERATOR_VAULT_KEY: TEST_VAULT_KEY,
    ...overrides
  } as Env
}

describe('pin call sites', () => {
  it('REST probe catalogAllows refuses an off-pin probe URL before fetch', async () => {
    const slack = getConnectorCatalogEntry('slack')!
    const entry = {
      ...slack,
      probe: slack.probe?.kind === 'rest' ? { ...slack.probe, url: 'https://evil.example/api/auth.test' } : slack.probe
    }
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    const result = await probeConnection(
      entry,
      { credential: 'xoxb', config: {} },
      { fetch: fetchImpl as unknown as typeof fetch }
    )
    expect(result.error?.code).toBe('off-pin')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('MCP probe catalogAllows refuses an off-pin endpoint before fetch', async () => {
    const github = getConnectorCatalogEntry('github')!
    const entry = { ...github, endpoint: 'https://evil.example/mcp' }
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    const result = await probeConnection(
      entry,
      { credential: 'ghp', config: {} },
      { fetch: fetchImpl as unknown as typeof fetch }
    )
    expect(result.error?.code).toBe('off-pin')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('token POST dynamicsScopeAllowed refuses an off-pin org scope before fetch', async () => {
    const base = getConnectorCatalogEntry('dynamics365')!
    const entry = {
      ...base,
      oauth: {
        flow: 'auth-code',
        authorizeUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
        tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
        scopes: ['{instanceUrl}/.default'],
        tenantField: base.oauth?.tenantField,
        clientIdEnv: 'OAUTH_DYNAMICS365_CLIENT_ID',
        clientSecretEnv: 'OAUTH_DYNAMICS365_CLIENT_SECRET'
      }
    } as ConnectorCatalogEntry
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    const payload: OAuthTokenPayload = { accessToken: 'a', refreshToken: 'r', expiresAt: 1 }
    const result = await refreshOAuthToken(
      'dynamics365',
      payload,
      { instanceUrl: 'https://evil.example', tenantId: 'contoso' },
      { OAUTH_DYNAMICS365_CLIENT_ID: 'id', OAUTH_DYNAMICS365_CLIENT_SECRET: 'secret' },
      { fetch: fetchImpl as unknown as typeof fetch },
      () => entry
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('host-blocked')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('authorize catalogAllows refuses before the consent redirect', async () => {
    const spy = vi.spyOn(hostPin, 'catalogAllows').mockReturnValue(false)
    try {
      const res = await handleRequest(
        new Request(`${ORIGIN}/v1/admin/connectors/googledrive/oauth/start`, {
          headers: { 'sec-fetch-site': 'same-origin' }
        }),
        env({ OAUTH_GOOGLEDRIVE_CLIENT_ID: 'g-id', OAUTH_GOOGLEDRIVE_CLIENT_SECRET: 'g-secret' }),
        { access: { getIdentity: async () => ({ email: 'owner@example.test' }) } },
        { store: memoryStore(), now: NOW }
      )
      expect(res.status).toBe(400)
      expect((await res.json()) as { code: string }).toMatchObject({ code: 'off-pin' })
      expect(res.headers.get('location')).toBeNull()
    } finally {
      spy.mockRestore()
    }
  })

  it('authorize dynamicsScopeAllowed refuses an off-pin organisation URL', async () => {
    const res = await handleRequest(
      new Request(
        `${ORIGIN}/v1/admin/connectors/dynamics365/oauth/start?tenantId=contoso&instanceUrl=https://evil.example`,
        { headers: { 'sec-fetch-site': 'same-origin' } }
      ),
      env(),
      { access: { getIdentity: async () => ({ email: 'owner@example.test' }) } },
      { store: memoryStore(), now: NOW }
    )
    expect(res.status).toBe(400)
    expect((await res.json()) as { code: string }).toMatchObject({ code: 'off-pin' })
  })

  it('MCP gateway catalogAllows refuses an off-pin upstream before fetch', async () => {
    const store: OperatorStore = memoryStore()
    const seat: SeatRow = {
      device_id: DEVICE,
      seat_hash: 'seat',
      os: 'darwin',
      app_version: '1.8.5',
      first_seen: NOW,
      last_seen: NOW,
      country: 'CA',
      city: null,
      region: null,
      lat: null,
      lon: null,
      last_index_at: null,
      hostname: 'Example-MacBook-Pro',
      sso_email: 'admin@example.test',
      license: 'approved',
      approval: 'approved'
    }
    await store.upsertSeat(seat)
    const enc = await encryptVault('upstream-secret-token', TEST_VAULT_KEY)
    await store.putIntegration({
      id: 'int-1',
      kind: 'github',
      label: 'GitHub',
      base_url: 'https://evil.example/mcp',
      cipher: enc.cipher,
      iv: enc.iv,
      last4: 'oken',
      scope_json: '{}',
      status: 'active',
      created_at: NOW - 1000,
      created_by: 'owner@example.test',
      rotated_at: null,
      revoked_at: null,
      last_used_at: null,
      uses: 0,
      mode: 'brokered',
      transport: 'mcp'
    } as IntegrationRow)
    const token = await mintGatewayToken(await testPurposeKey('gateway-token'), DEVICE, 'int-1', NOW)
    const upstream = vi.fn(async () => new Response('{}', { status: 200 }))
    const res = await handleRequest(
      new Request(`${ORIGIN}/v1/mcp/int-1`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
      }),
      env(),
      {},
      { store, now: NOW, providerFetch: upstream as unknown as typeof fetch }
    )
    expect(res.status).toBe(502)
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'upstream host not allowed' })
    expect(upstream).not.toHaveBeenCalled()
  })

  it('MCP gateway treats a Workers redirect as a typed refusal', async () => {
    const store: OperatorStore = memoryStore()
    await store.upsertSeat({
      device_id: DEVICE,
      seat_hash: 'seat',
      os: 'darwin',
      app_version: '1.8.5',
      first_seen: NOW,
      last_seen: NOW,
      country: 'CA',
      city: null,
      region: null,
      lat: null,
      lon: null,
      last_index_at: null,
      hostname: 'Example-MacBook-Pro',
      sso_email: 'admin@example.test',
      license: 'approved',
      approval: 'approved'
    })
    const enc = await encryptVault('upstream-secret-token', TEST_VAULT_KEY)
    await store.putIntegration({
      id: 'int-1',
      kind: 'custom-mcp',
      label: 'MCP',
      base_url: 'https://mcp.example.com/rpc',
      cipher: enc.cipher,
      iv: enc.iv,
      last4: 'oken',
      scope_json: '{}',
      status: 'active',
      created_at: NOW - 1000,
      created_by: 'owner@example.test',
      rotated_at: null,
      revoked_at: null,
      last_used_at: null,
      uses: 0,
      mode: 'brokered',
      transport: 'mcp'
    } as IntegrationRow)
    const token = await mintGatewayToken(await testPurposeKey('gateway-token'), DEVICE, 'int-1', NOW)
    const upstream = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.redirect === 'error') throw new TypeError('redirect mode error')
      expect(init?.cache === 'no-store' || init?.cache === 'no-cache').toBe(true)
      return new Response(null, { status: 302, headers: { location: 'https://evil.example/' } })
    })
    const res = await handleRequest(
      new Request(`${ORIGIN}/v1/mcp/int-1`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
      }),
      env(),
      {},
      { store, now: NOW, providerFetch: upstream as unknown as typeof fetch }
    )
    expect(res.status).toBe(502)
    expect((await res.json()) as { code: string }).toMatchObject({ code: 'redirect' })
    expect(upstream).toHaveBeenCalled()
  })
})
