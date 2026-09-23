import { describe, expect, it } from 'vitest'
import { handleRequest, type Env } from './index'
import { hmacHex } from './hmac'
import { sha256Hex } from './crypto'
import { ingestCanonical, OPERATOR_HMAC_HEADERS } from '../../src/shared/operator-hmac'
import { verifyOperatorLicense } from '../../src/shared/operator-license'
import { buildDashboard } from './dashboard'
import { memoryStore } from './store'
import { TEST_INGEST_SECRET, TEST_PROMPT_KEY, TEST_VAULT_KEY } from './test-fixtures'

const NOW = 1_725_000_000_000
const SECRET = 'sk-ant-api03-OPERATOR-VAULT-TEST-only-xx99'

function env(): Env {
  return {
    OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET,
    OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
    OPERATOR_ADMIN_EMAILS: 'admin.one@example.test,admin.two@example.test',
    OPERATOR_SKILL_PRIVATE_KEY: 'unused',
    OPERATOR_VAULT_KEY: TEST_VAULT_KEY
  }
}

const tony = { getIdentity: async () => ({ email: 'admin.one@example.test' }) }

async function signed(
  path: string,
  body: Record<string, unknown>,
  deviceId: string,
  nonce: string,
  now = NOW
) {
  const bodyText = JSON.stringify(body)
  const ts = String(now)
  const sig = await hmacHex(TEST_INGEST_SECRET, ingestCanonical(ts, nonce, deviceId, await sha256Hex(bodyText)))
  return handleRequest(
    new Request(`https://operator.test${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [OPERATOR_HMAC_HEADERS.ts]: ts,
        [OPERATOR_HMAC_HEADERS.nonce]: nonce,
        [OPERATOR_HMAC_HEADERS.device]: deviceId,
        [OPERATOR_HMAC_HEADERS.sig]: sig
      },
      body: bodyText
    }),
    env(),
    {},
    { store, now }
  )
}

let store = memoryStore()

describe('Operator generate license', () => {
  it('reports the backend issuance capability in dashboard JSON', async () => {
    store = memoryStore()
    const request = () => new Request('https://operator.test/v1/admin/dashboard')
    const disabled = await handleRequest(request(), env(), { access: tony }, { store, now: NOW })
    const disabledBody = await disabled.json() as { licenses: { lifetimeIssuanceEnabled?: boolean } }
    expect(disabledBody.licenses.lifetimeIssuanceEnabled).toBe(false)
    const enabled = await handleRequest(request(), { ...env(), OPERATOR_LIFETIME_ISSUANCE_ENABLED: '1' }, { access: tony }, { store, now: NOW })
    const enabledBody = await enabled.json() as { licenses: { lifetimeIssuanceEnabled?: boolean } }
    expect(enabledBody.licenses.lifetimeIssuanceEnabled).toBe(true)
  })

  it('keeps lifetime issuance disabled by default and mints V2 only with the explicit backend gate', async () => {
    store = memoryStore()
    const request = () => new Request('https://operator.test/v1/admin/licenses/generate', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ duration: 'lifetime' })
    })
    const disabled = await handleRequest(request(), env(), { access: tony }, { store, now: NOW })
    expect(disabled.status).toBe(403)
    expect(await store.listIssuedLicenses()).toHaveLength(0)

    const enabledEnv = { ...env(), OPERATOR_LIFETIME_ISSUANCE_ENABLED: '1' }
    const enabled = await handleRequest(request(), enabledEnv, { access: tony }, { store, now: NOW })
    expect(enabled.status).toBe(200)
    const body = await enabled.json() as { license: string; jti: string; days: number; exp: number }
    expect(body.license).toMatch(/^METIS-OP-2\./)
    expect(body.days).toBe(0)
    expect(body.exp).toBe(0)
    expect(await verifyOperatorLicense(TEST_INGEST_SECRET, body.license, NOW + 40 * 365 * 86_400_000)).toMatchObject({ ok: true })
    const stored = await store.getIssuedLicense(body.jti)
    expect(stored).toMatchObject({ days: 0, exp: 0, revoked: 0 })
    expect(JSON.stringify(stored)).not.toContain(body.license)
    expect((await store.listAudit(10))[0].detail).toContain('lifetime')
  })

  it('does not interpret days zero or ambiguous requests as lifetime, even when enabled', async () => {
    store = memoryStore()
    for (const requestBody of [
      { days: 0 },
      { days: 365, duration: 'lifetime' },
      { duration: 'forever' }
    ]) {
      const res = await handleRequest(new Request('https://operator.test/v1/admin/licenses/generate', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(requestBody)
      }), { ...env(), OPERATOR_LIFETIME_ISSUANCE_ENABLED: '1' }, { access: tony }, { store, now: NOW })
      expect(res.status).toBe(400)
    }
    expect(await store.listIssuedLicenses()).toHaveLength(0)
  })

  it('mints a token Tony can paste, stores last4 only, and 401s without Access', async () => {
    store = memoryStore()
    const unauth = await handleRequest(
      new Request('https://operator.test/v1/admin/licenses/generate', {
        method: 'POST',
        body: JSON.stringify({ days: 30 })
      }),
      env(),
      {},
      { store, now: NOW }
    )
    expect(unauth.status).toBe(401)
    expect(await unauth.json()).toEqual({ ok: false, error: 'Access required' })

    const res = await handleRequest(
      new Request('https://operator.test/v1/admin/licenses/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ days: 30 })
      }),
      env(),
      { access: tony },
      { store, now: NOW }
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      ok: boolean
      license: string
      last4: string
      jti: string
      days: number
      exp: number
    }
    expect(body.ok).toBe(true)
    expect(body.days).toBe(30)
    expect(body.license.startsWith('METIS-OP-1.')).toBe(true)
    expect(body.license.length).toBeLessThanOrEqual(200)
    expect(JSON.stringify(await store.listIssuedLicenses())).not.toContain(body.license)
    expect((await store.getIssuedLicense(body.jti))?.last4).toBe(body.last4)
    const verified = await verifyOperatorLicense(TEST_INGEST_SECRET, body.license, NOW)
    expect(verified.ok).toBe(true)

    const badDays = await handleRequest(
      new Request('https://operator.test/v1/admin/licenses/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ days: 999 })
      }),
      env(),
      { access: tony },
      { store, now: NOW }
    )
    expect(badDays.status).toBe(400)
  })

  it('authorizes platform keys after an active license heartbeat, not after expiry', async () => {
    store = memoryStore()
    await handleRequest(
      new Request('https://operator.test/v1/admin/keys', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'anthropic', secret: SECRET })
      }),
      env(),
      { access: tony },
      { store, now: NOW }
    )
    const minted = await handleRequest(
      new Request('https://operator.test/v1/admin/licenses/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ days: 7 })
      }),
      env(),
      { access: tony },
      { store, now: NOW }
    )
    const lic = (await minted.json()) as { jti: string; last4: string; exp: number }

    const pending = await signed(
      '/v1/heartbeat',
      { os: 'darwin', appVersion: '1.8.3', license: 'unlicensed' },
      'device-lic',
      'hb-pending'
    )
    const pendingJson = (await pending.json()) as { approved?: boolean; fundedProviders?: string[] }
    expect(pendingJson.approved).toBe(false)
    expect(pendingJson.fundedProviders).toEqual([])

    const active = await signed(
      '/v1/heartbeat',
      {
        os: 'darwin',
        appVersion: '1.8.3',
        license: 'licensed',
        licenseLast4: lic.last4,
        licenseId: lic.jti
      },
      'device-lic',
      'hb-lic'
    )
    const activeJson = (await active.json()) as { approved?: boolean; fundedProviders?: string[] }
    expect(activeJson.approved).toBe(true)
    expect(activeJson.fundedProviders).toEqual(['anthropic'])

    const useBody = JSON.stringify({
      provider: 'anthropic',
      model: 'claude-haiku-4-5-20251001',
      messages: [{ role: 'user', content: 'hi' }]
    })
    const ts = String(NOW)
    const nonce = 'use-lic'
    const deviceId = 'device-lic'
    const useOk = await handleRequest(
      new Request('https://operator.test/v1/use', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [OPERATOR_HMAC_HEADERS.ts]: ts,
          [OPERATOR_HMAC_HEADERS.nonce]: nonce,
          [OPERATOR_HMAC_HEADERS.device]: deviceId,
          [OPERATOR_HMAC_HEADERS.sig]: await hmacHex(
            TEST_INGEST_SECRET,
            ingestCanonical(ts, nonce, deviceId, await sha256Hex(useBody))
          )
        },
        body: useBody
      }),
      env(),
      {},
      {
        store,
        now: NOW,
        providerFetch: async () =>
          new Response(JSON.stringify({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
      }
    )
    expect(useOk.status).toBe(200)
    expect(((await useOk.json()) as { text?: string }).text).toBe('ok')

    const expiredBeat = await signed(
      '/v1/heartbeat',
      {
        os: 'darwin',
        appVersion: '1.8.3',
        license: 'licensed',
        licenseLast4: lic.last4,
        licenseId: lic.jti
      },
      'device-lic',
      'hb-exp',
      lic.exp * 1000
    )
    const expiredJson = (await expiredBeat.json()) as { approved?: boolean; fundedProviders?: string[] }
    expect(expiredJson.approved).toBe(false)
    expect(expiredJson.fundedProviders).toEqual([])
  })

  it('stores and displays licensed · last4 when heartbeat sends member-pass unlicensed plus Operator jti', async () => {
    store = memoryStore()
    const minted = await handleRequest(
      new Request('https://operator.test/v1/admin/licenses/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ days: 7 })
      }),
      env(),
      { access: tony },
      { store, now: NOW }
    )
    const lic = (await minted.json()) as { jti: string; last4: string }

    const activate = await signed(
      '/v1/heartbeat',
      {
        os: 'darwin',
        appVersion: '1.8.6',
        hostname: 'Totos-Mac.local',
        license: 'unlicensed',
        licenseLast4: lic.last4,
        licenseId: lic.jti
      },
      'baa2dc6edd670a9894ed402b5a9b9246',
      'hb-member-unlicensed'
    )
    expect(activate.status).toBe(200)
    const seat = await store.getSeat('baa2dc6edd670a9894ed402b5a9b9246')
    expect(seat?.license).toBe(`licensed · ${lic.last4}`)
    expect(seat?.license_jti).toBe(lic.jti)

    const wipe = await signed(
      '/v1/heartbeat',
      { os: 'darwin', appVersion: '1.8.6', hostname: 'Totos-Mac.local', license: 'unlicensed' },
      'baa2dc6edd670a9894ed402b5a9b9246',
      'hb-member-unlicensed-later'
    )
    expect(wipe.status).toBe(200)
    expect((await store.getSeat('baa2dc6edd670a9894ed402b5a9b9246'))?.license).toBe(`licensed · ${lic.last4}`)

    const dash = await buildDashboard(store, 'admin.one@example.test', NOW)
    const row = dash.licenses.rows.find((r) => r.device === 'baa2dc6edd670a9894ed402b5a9b9246')
    expect(row?.hostname).toBe('Totos-Mac.local')
    expect(row?.license).toBe(`licensed · ${lic.last4}`)
    expect(row?.keysAuthorized).toBe(true)
  })
})
