import { describe, expect, it } from 'vitest'
import { handleRequest, type Env } from './index'
import { hmacHex } from './hmac'
import { sha256Hex } from './crypto'
import { ingestCanonical, OPERATOR_HMAC_HEADERS, OPERATOR_LICENSE_HEADER } from '../../src/shared/operator-hmac'
import { verifyOperatorLicense } from '../../src/shared/operator-license'
import { buildDashboard } from './dashboard'
import { memoryStore } from './store'
import {
  testPurposeKey,
  TEST_ROOT_SECRET,
  TEST_INGEST_SECRET,
  TEST_PROMPT_KEY,
  TEST_ADMIN_EMAILS,
  TEST_VAULT_KEY,
  syntheticProviderKey
} from './test-fixtures'

const NOW = 1_725_000_000_000
const SECRET = syntheticProviderKey('anthropic')

function env(): Env {
  return {
    OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET,
    OPERATOR_ROOT_SECRET: TEST_ROOT_SECRET,
    OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
    ADMIN_EMAILS: TEST_ADMIN_EMAILS,
    OPERATOR_SKILL_PRIVATE_KEY: 'unused',
    OPERATOR_VAULT_KEY: TEST_VAULT_KEY
  }
}

const ownerAccess = { getIdentity: async () => ({ email: 'owner@example.test' }) }

async function signed(
  path: string,
  body: Record<string, unknown>,
  deviceId: string,
  nonce: string,
  now = NOW,
  licenseToken?: string
) {
  const bodyText = JSON.stringify(body)
  const ts = String(now)
  const sig = await hmacHex(
    licenseToken ?? TEST_INGEST_SECRET,
    ingestCanonical(ts, nonce, deviceId, await sha256Hex(bodyText))
  )
  return handleRequest(
    new Request(`https://operator.test${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(licenseToken ? { [OPERATOR_LICENSE_HEADER]: licenseToken } : {}),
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
  it('mints a token the owner can paste, stores last4 only, and 401s without Access', async () => {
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
      { access: ownerAccess },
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
    const verified = await verifyOperatorLicense(await testPurposeKey('license'), body.license, NOW)
    expect(verified.ok).toBe(true)

    const badDays = await handleRequest(
      new Request('https://operator.test/v1/admin/licenses/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ days: 999 })
      }),
      env(),
      { access: ownerAccess },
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
      { access: ownerAccess },
      { store, now: NOW }
    )
    const minted = await handleRequest(
      new Request('https://operator.test/v1/admin/licenses/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ days: 7 })
      }),
      env(),
      { access: ownerAccess },
      { store, now: NOW }
    )
    const lic = (await minted.json()) as { jti: string; last4: string; exp: number; license: string }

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
      'hb-lic',
      NOW,
      lic.license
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
          new Response(
            JSON.stringify({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' }
            }
          )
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
      { access: ownerAccess },
      { store, now: NOW }
    )
    const lic = (await minted.json()) as { jti: string; last4: string; license: string }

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
      'hb-member-unlicensed',
      NOW,
      lic.license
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

    const dash = await buildDashboard(store, 'owner@example.test', NOW)
    const row = dash.licenses.rows.find((r) => r.device === 'baa2dc6edd670a9894ed402b5a9b9246')
    expect(row?.hostname).toBe('Totos-Mac.local')
    expect(row?.license).toBe(`licensed · ${lic.last4}`)
    expect(row?.keysAuthorized).toBe(true)
  })

  it('removes an issued license and unbinds its seat, and deletes a stale seat cleanly', async () => {
    store = memoryStore()
    const minted = await handleRequest(
      new Request('https://operator.test/v1/admin/licenses/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ days: 7 })
      }),
      env(),
      { access: ownerAccess },
      { store, now: NOW }
    )
    const lic = (await minted.json()) as { license: string; jti: string; last4: string }
    await signed(
      '/v1/heartbeat',
      { os: 'darwin', appVersion: '2.0.0', hostname: 'Stale-Mac.local', licenseLast4: lic.last4, licenseId: lic.jti },
      'stale-device-001',
      'hb-stale-1',
      NOW,
      lic.license
    )
    expect((await store.getSeat('stale-device-001'))?.license_jti).toBe(lic.jti)

    const delLic = await handleRequest(
      new Request(`https://operator.test/v1/admin/licenses/issued/${lic.jti}`, { method: 'DELETE' }),
      env(),
      { access: ownerAccess },
      { store, now: NOW }
    )
    expect(delLic.status).toBe(200)
    expect(await store.getIssuedLicense(lic.jti)).toBeNull()
    expect((await store.getSeat('stale-device-001'))?.license_jti).toBeNull()

    const delSeat = await handleRequest(
      new Request('https://operator.test/v1/admin/seats/stale-device-001', { method: 'DELETE' }),
      env(),
      { access: ownerAccess },
      { store, now: NOW }
    )
    expect(delSeat.status).toBe(200)
    expect(await store.getSeat('stale-device-001')).toBeNull()

    const missing = await handleRequest(
      new Request('https://operator.test/v1/admin/seats/does-not-exist', { method: 'DELETE' }),
      env(),
      { access: ownerAccess },
      { store, now: NOW }
    )
    expect(missing.status).toBe(404)
  })
})
