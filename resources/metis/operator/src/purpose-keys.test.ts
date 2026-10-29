import { describe, expect, it } from 'vitest'
import { generateOperatorLicense } from '../../src/shared/operator-license'
import { mintGatewayToken, verifyGatewayToken } from './connectors/gateway-token'
import { mintOAuthState, verifyOAuthState } from './connectors/oauth'
import { LEGACY_LICENSE_VERIFY_SUNSET_MS, purposeSecret, verifyLicenseToken } from './purpose-keys'
import { handleMcpGateway } from './routes/mcp-gateway'
import { memoryStore } from './store'
import { TEST_INGEST_SECRET, TEST_VAULT_KEY } from './test-fixtures'

const NOW = 1_725_000_000_000
const ROOT = 'synthetic-root-secret-not-the-legacy-one'
const env = { OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET, OPERATOR_ROOT_SECRET: ROOT }

describe('purposeSecret (SEC-T H2)', () => {
  it('fails closed without a root secret, or when the root equals the legacy secret', async () => {
    expect(await purposeSecret({ OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET }, 'gateway-token')).toBeNull()
    expect(
      await purposeSecret(
        { OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET, OPERATOR_ROOT_SECRET: TEST_INGEST_SECRET },
        'license'
      )
    ).toBeNull()
  })

  it('derives a different key per purpose, none equal to the legacy or root secret', async () => {
    const keys = await Promise.all(
      (['gateway-token', 'oauth-state', 'license'] as const).map((p) => purposeSecret(env, p))
    )
    expect(new Set(keys).size).toBe(3)
    for (const k of keys) {
      expect(k).not.toBe(TEST_INGEST_SECRET)
      expect(k).not.toBe(ROOT)
    }
  })

  it('a token signed for one purpose fails verification under another', async () => {
    const gateway = (await purposeSecret(env, 'gateway-token'))!
    const oauth = (await purposeSecret(env, 'oauth-state'))!
    const token = await mintGatewayToken(gateway, 'device-a-0001', 'conn-1', NOW)
    expect((await verifyGatewayToken(gateway, token, NOW)).ok).toBe(true)
    expect((await verifyGatewayToken(oauth, token, NOW)).ok).toBe(false)

    const state = await mintOAuthState(oauth, 'hubspot', 'admin@example.test', crypto.randomUUID(), NOW)
    expect((await verifyOAuthState(oauth, state, NOW, async () => false)).ok).toBe(true)
    expect((await verifyOAuthState(gateway, state, NOW, async () => false)).ok).toBe(false)
  })
})

describe('the legacy fleet secret cannot mint Worker-issued credentials', () => {
  const gatewayEnv = { OPERATOR_VAULT_KEY: TEST_VAULT_KEY, ...env }
  function gatewayRequest(token: string): Request {
    return new Request('https://operator.test/v1/mcp/conn-1', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: '{}'
    })
  }

  it('rejects a gateway token forged for another device id with the legacy secret', async () => {
    const forged = await mintGatewayToken(TEST_INGEST_SECRET, 'device-victim-0001', 'conn-1', NOW)
    const res = await handleMcpGateway(gatewayRequest(forged), memoryStore(), gatewayEnv, 'conn-1', NOW)
    expect(res.status).toBe(401)
    expect(((await res.json()) as { code: string }).code).toBe('bad-signature')
  })

  it('refuses gateway calls with 503 when no root secret is bound (never falls back to the legacy secret)', async () => {
    const forged = await mintGatewayToken(TEST_INGEST_SECRET, 'device-victim-0001', 'conn-1', NOW)
    const res = await handleMcpGateway(
      gatewayRequest(forged),
      memoryStore(),
      { OPERATOR_VAULT_KEY: TEST_VAULT_KEY, OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET },
      'conn-1',
      NOW
    )
    expect(res.status).toBe(503)
  })
})

describe('licence verification migration window', () => {
  it('accepts a licence signed with the derived key', async () => {
    const minted = await generateOperatorLicense((await purposeSecret(env, 'license'))!, { days: 30, now: NOW })
    expect((await verifyLicenseToken(env, minted.token, NOW)).ok).toBe(true)
  })

  it('still accepts a pre-derivation (legacy-signed) licence before the sunset, never after', async () => {
    const legacy = await generateOperatorLicense(TEST_INGEST_SECRET, { days: 30, now: NOW })
    expect((await verifyLicenseToken(env, legacy.token, NOW)).ok).toBe(true)
    const late = LEGACY_LICENSE_VERIFY_SUNSET_MS + 1000
    const lateLegacy = await generateOperatorLicense(TEST_INGEST_SECRET, { days: 30, now: late })
    expect((await verifyLicenseToken(env, lateLegacy.token, late)).ok).toBe(false)
  })

  it('rejects a licence signed with an unrelated secret', async () => {
    const other = await generateOperatorLicense('some-other-secret', { days: 30, now: NOW })
    expect((await verifyLicenseToken(env, other.token, NOW)).ok).toBe(false)
  })
})
