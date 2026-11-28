import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLOCK_SKEW_MS,
  JWKS_CACHE_MAX,
  JWKS_TTL_MS,
  botProfile,
  clearJwksCache,
  graphCallbackProfile,
  presenceProfile,
  verifyRs256Jwt
} from './entra-jwt'
import {
  APP_ID,
  DEVICE_A,
  NOW_MS,
  NOW_SEC,
  OID,
  OTHER_TENANT,
  TENANT,
  syntheticGuid,
  fixturePublicJwk,
  graphCallbackClaims,
  jsonResponse,
  presenceClaims,
  resetHarness,
  signJwt
} from './testing/support'

const tenants = [TENANT]

function withBrokenSignature(token: string): string {
  const parts = token.split('.')
  const signature = parts[2] ?? ''
  const at = Math.min(4, Math.max(0, signature.length - 1))
  const next = signature.charAt(at) === 'A' ? 'B' : 'A'
  const broken = `${signature.slice(0, at)}${next}${signature.slice(at + 1)}`
  return `${parts[0]}.${parts[1]}.${broken}`
}

function jwksFetch(keys: JsonWebKey[]): { fetch: typeof fetch; count: () => number } {
  let hits = 0
  const fetchImpl: typeof fetch = async () => {
    hits += 1
    return jsonResponse(200, { keys })
  }
  return { fetch: fetchImpl, count: () => hits }
}

describe('presence JWT', () => {
  beforeEach(async () => {
    await resetHarness()
    clearJwksCache()
    vi.spyOn(Date, 'now').mockReturnValue(NOW_MS)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('accepts a signed token and returns oid and tid', async () => {
    const token = await signJwt(presenceClaims())
    const gateway = jwksFetch([fixturePublicJwk()])
    const result = await verifyRs256Jwt(token, presenceProfile(APP_ID, tenants), NOW_MS, gateway.fetch)
    expect(result).toEqual({ ok: true, oid: OID, tid: TENANT, deviceId: '' })
    expect(gateway.count()).toBe(1)
  })

  it('accepts the bare app id audience as well as the api:// form', async () => {
    const token = await signJwt(presenceClaims({ aud: APP_ID }))
    const gateway = jwksFetch([fixturePublicJwk()])
    const result = await verifyRs256Jwt(token, presenceProfile(APP_ID, tenants), NOW_MS, gateway.fetch)
    expect(result.ok).toBe(true)
  })

  it('reuses a cached JWKS for a known kid', async () => {
    const gateway = jwksFetch([fixturePublicJwk()])
    const profile = presenceProfile(APP_ID, tenants)
    await verifyRs256Jwt(await signJwt(presenceClaims()), profile, NOW_MS, gateway.fetch)
    await verifyRs256Jwt(await signJwt(presenceClaims()), profile, NOW_MS, gateway.fetch)
    expect(gateway.count()).toBe(1)
  })

  it('refuses the wrong audience', async () => {
    const token = await signJwt(presenceClaims({ aud: 'api://not-the-presence-app' }))
    const gateway = jwksFetch([fixturePublicJwk()])
    const result = await verifyRs256Jwt(token, presenceProfile(APP_ID, tenants), NOW_MS, gateway.fetch)
    expect(result).toEqual({ ok: false, reason: 'unauthorized' })
  })

  it('refuses a tenant that is not allowed without fetching keys', async () => {
    const token = await signJwt(
      presenceClaims({
        tid: OTHER_TENANT,
        iss: `https://login.microsoftonline.com/${OTHER_TENANT}/v2.0`
      })
    )
    const gateway = jwksFetch([fixturePublicJwk()])
    const result = await verifyRs256Jwt(token, presenceProfile(APP_ID, tenants), NOW_MS, gateway.fetch)
    expect(result).toEqual({ ok: false, reason: 'tenant' })
    expect(gateway.count()).toBe(0)
    const tampered = withBrokenSignature(token)
    const forged = jwksFetch([fixturePublicJwk()])
    const denied = await verifyRs256Jwt(tampered, presenceProfile(APP_ID, tenants), NOW_MS, forged.fetch)
    expect(denied).toEqual({ ok: false, reason: 'tenant' })
    expect(forged.count()).toBe(0)
  })

  it('refuses an issuer tenant that does not match tid', async () => {
    const token = await signJwt(
      presenceClaims({ iss: `https://login.microsoftonline.com/${OTHER_TENANT}/v2.0` })
    )
    const gateway = jwksFetch([fixturePublicJwk()])
    const result = await verifyRs256Jwt(token, presenceProfile(APP_ID, tenants), NOW_MS, gateway.fetch)
    expect(result).toEqual({ ok: false, reason: 'tenant' })
  })

  it('refuses an expired token beyond the 60 second skew', async () => {
    const token = await signJwt(presenceClaims({ exp: NOW_SEC - CLOCK_SKEW_MS / 1000 - 30 }))
    const gateway = jwksFetch([fixturePublicJwk()])
    const result = await verifyRs256Jwt(token, presenceProfile(APP_ID, tenants), NOW_MS, gateway.fetch)
    expect(result).toEqual({ ok: false, reason: 'unauthorized' })
  })

  it('accepts a token that expired inside the 60 second skew', async () => {
    const token = await signJwt(presenceClaims({ exp: NOW_SEC - 30 }))
    const gateway = jwksFetch([fixturePublicJwk()])
    const result = await verifyRs256Jwt(token, presenceProfile(APP_ID, tenants), NOW_MS, gateway.fetch)
    expect(result.ok).toBe(true)
  })

  it('refuses a token whose nbf is beyond the skew', async () => {
    const token = await signJwt(presenceClaims({ nbf: NOW_SEC + CLOCK_SKEW_MS / 1000 + 30 }))
    const gateway = jwksFetch([fixturePublicJwk()])
    const result = await verifyRs256Jwt(token, presenceProfile(APP_ID, tenants), NOW_MS, gateway.fetch)
    expect(result).toEqual({ ok: false, reason: 'unauthorized' })
  })

  it('accepts a token whose nbf is inside the skew', async () => {
    const token = await signJwt(presenceClaims({ nbf: NOW_SEC + 30 }))
    const gateway = jwksFetch([fixturePublicJwk()])
    const result = await verifyRs256Jwt(token, presenceProfile(APP_ID, tenants), NOW_MS, gateway.fetch)
    expect(result.ok).toBe(true)
  })

  it('refuses a token that is missing Presence.Join', async () => {
    const token = await signJwt(presenceClaims({ scp: 'User.Read' }))
    const gateway = jwksFetch([fixturePublicJwk()])
    const result = await verifyRs256Jwt(token, presenceProfile(APP_ID, tenants), NOW_MS, gateway.fetch)
    expect(result).toEqual({ ok: false, reason: 'scope' })
  })

  it('accepts Presence.Join among other scopes', async () => {
    const token = await signJwt(presenceClaims({ scp: 'email Presence.Join profile' }))
    const gateway = jwksFetch([fixturePublicJwk()])
    const result = await verifyRs256Jwt(token, presenceProfile(APP_ID, tenants), NOW_MS, gateway.fetch)
    expect(result.ok).toBe(true)
  })

  it('keeps cached keys when a refresh for an unknown kid fails', async () => {
    let hits = 0
    const fetchImpl: typeof fetch = async () => {
      hits += 1
      if (hits === 1) return jsonResponse(200, { keys: [fixturePublicJwk()] })
      throw new Error('jwks down')
    }
    const profile = presenceProfile(APP_ID, tenants)
    const good = await verifyRs256Jwt(await signJwt(presenceClaims()), profile, NOW_MS, fetchImpl)
    expect(good.ok).toBe(true)
    const unknown = await signJwt(presenceClaims(), { kid: 'missing-kid' })
    const missed = await verifyRs256Jwt(unknown, profile, NOW_MS, fetchImpl)
    expect(missed).toEqual({ ok: false, reason: 'unauthorized' })
    const again = await verifyRs256Jwt(await signJwt(presenceClaims()), profile, NOW_MS, fetchImpl)
    expect(again.ok).toBe(true)
    expect(hits).toBe(2)
  })

  it('does not report a tenant refusal for a token with a bad signature', async () => {
    const token = await signJwt(presenceClaims())
    const tampered = withBrokenSignature(token)
    const gateway = jwksFetch([fixturePublicJwk()])
    const result = await verifyRs256Jwt(tampered, presenceProfile(APP_ID, tenants), NOW_MS, gateway.fetch)
    expect(result).toEqual({ ok: false, reason: 'unauthorized' })
  })

  it('refuses an unknown kid and refreshes the JWKS only once', async () => {
    const token = await signJwt(presenceClaims())
    const gateway = jwksFetch([{ ...fixturePublicJwk(), kid: 'some-other-kid' }])
    const result = await verifyRs256Jwt(token, presenceProfile(APP_ID, tenants), NOW_MS, gateway.fetch)
    expect(result).toEqual({ ok: false, reason: 'unauthorized' })
    expect(gateway.count()).toBe(2)
  })

  it('refuses alg none and does not fetch a JWKS', async () => {
    const token = await signJwt(presenceClaims(), { alg: 'none' })
    const gateway = jwksFetch([fixturePublicJwk()])
    const result = await verifyRs256Jwt(token, presenceProfile(APP_ID, tenants), NOW_MS, gateway.fetch)
    expect(result).toEqual({ ok: false, reason: 'unauthorized' })
    expect(gateway.count()).toBe(0)
  })

  it('refuses a tampered signature', async () => {
    const token = await signJwt(presenceClaims())
    const parts = token.split('.')
    const flipped = parts[2].slice(0, -2) + (parts[2].endsWith('a') ? 'b' : 'a')
    const gateway = jwksFetch([fixturePublicJwk()])
    const result = await verifyRs256Jwt(
      `${parts[0]}.${parts[1]}.${flipped}`,
      presenceProfile(APP_ID, tenants),
      NOW_MS,
      gateway.fetch
    )
    expect(result).toEqual({ ok: false, reason: 'unauthorized' })
  })

  it('accepts a Graph callback key whose jwk alg is RSA256', async () => {
    const token = await signJwt(graphCallbackClaims())
    const gateway = jwksFetch([{ ...fixturePublicJwk(), alg: 'RSA256' }])
    const result = await verifyRs256Jwt(token, graphCallbackProfile(APP_ID, tenants), NOW_MS, gateway.fetch)
    expect(result.ok).toBe(true)
  })

  it('does not require Presence.Join on a bot-framework token', async () => {
    const serviceUrl = 'https://smba.trafficmanager.net/amer/'
    const token = await signJwt({
      aud: APP_ID,
      iss: 'https://api.botframework.com',
      serviceUrl,
      nbf: NOW_SEC - 10,
      exp: NOW_SEC + 3600
    })
    const gateway = jwksFetch([{ ...fixturePublicJwk(), endorsements: ['msteams'] }])
    const result = await verifyRs256Jwt(token, botProfile(APP_ID), NOW_MS, gateway.fetch)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.serviceUrl).toBe(serviceUrl)
  })

  it('returns a guid device id from the token', async () => {
    const deviceId = DEVICE_A
    const token = await signJwt(presenceClaims({ deviceid: deviceId.toUpperCase() }))
    const gateway = jwksFetch([fixturePublicJwk()])
    const result = await verifyRs256Jwt(token, presenceProfile(APP_ID, tenants), NOW_MS, gateway.fetch)
    expect(result).toEqual({ ok: true, oid: OID, tid: TENANT, deviceId })
  })

  it('ignores a device id that is not a guid', async () => {
    const token = await signJwt(presenceClaims({ deviceid: 'desk-1' }))
    const gateway = jwksFetch([fixturePublicJwk()])
    const result = await verifyRs256Jwt(token, presenceProfile(APP_ID, tenants), NOW_MS, gateway.fetch)
    expect(result).toEqual({ ok: true, oid: OID, tid: TENANT, deviceId: '' })
  })

  it('refetches a JWKS after the 24 hour cache TTL', async () => {
    const gateway = jwksFetch([fixturePublicJwk()])
    const profile = presenceProfile(APP_ID, tenants)
    const token = await signJwt(presenceClaims())
    await verifyRs256Jwt(token, profile, NOW_MS, gateway.fetch)
    const later = NOW_MS + JWKS_TTL_MS + 1
    vi.spyOn(Date, 'now').mockReturnValue(later)
    await verifyRs256Jwt(token, profile, later, gateway.fetch)
    expect(gateway.count()).toBe(2)
  })

  it('keeps at most eight JWKS documents and refetches an evicted tenant', async () => {
    const ids = Array.from({ length: JWKS_CACHE_MAX + 1 }, (_, index) => syntheticGuid(80 + index))
    const gateway = jwksFetch([fixturePublicJwk()])
    const profile = presenceProfile(APP_ID, ids)
    for (const tid of ids) {
      const token = await signJwt(
        presenceClaims({ tid, iss: `https://login.microsoftonline.com/${tid}/v2.0` })
      )
      const result = await verifyRs256Jwt(token, profile, NOW_MS, gateway.fetch)
      expect(result.ok).toBe(true)
    }
    expect(gateway.count()).toBe(ids.length)
    const newest = ids[ids.length - 1]
    const kept = await verifyRs256Jwt(
      await signJwt(presenceClaims({ tid: newest, iss: `https://login.microsoftonline.com/${newest}/v2.0` })),
      profile,
      NOW_MS,
      gateway.fetch
    )
    expect(kept.ok).toBe(true)
    expect(gateway.count()).toBe(ids.length)
    const oldest = ids[0]
    const evicted = await verifyRs256Jwt(
      await signJwt(presenceClaims({ tid: oldest, iss: `https://login.microsoftonline.com/${oldest}/v2.0` })),
      profile,
      NOW_MS,
      gateway.fetch
    )
    expect(evicted.ok).toBe(true)
    expect(gateway.count()).toBe(ids.length + 1)
  })
})
