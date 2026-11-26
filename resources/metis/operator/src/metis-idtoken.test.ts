import { createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { metisKeyId, pkceChallenge } from '../../src/shared/metis-identity-token'
import {
  looksLikeMetisToken,
  metisEnrollConfigFromEnv,
  verifyMetisEnrollToken,
  type MetisEnrollConfig
} from './metis-idtoken'

const NOW = 1_800_000_000_000
const NOW_SEC = NOW / 1000
const TENANT = '11111111-2222-4333-8444-555555555555'
const VERIFIER = 'a-pkce-verifier-that-is-long-enough-0123456789'

const { privateKey } = generateKeyPairSync('ed25519')
const PUBLIC = createPublicKey(privateKey).export({ format: 'jwk' }).x as string
const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')

async function mint(
  overrides: Record<string, unknown> = {},
  key: KeyObject = privateKey,
  raw = PUBLIC
): Promise<string> {
  const kid = await metisKeyId(Buffer.from(raw, 'base64url'))
  const claims = {
    iss: 'metis-identity/metis',
    aud: 'metis-operator',
    sub: 'User-Id-1',
    email: 'sam.lee@example.test',
    name: 'Sam Lee',
    tid: TENANT,
    trust: 'proxy',
    pkce: await pkceChallenge(VERIFIER),
    iat: NOW_SEC - 30,
    exp: NOW_SEC + 570,
    jti: 'jti-0001',
    ...overrides
  }
  const input = `${b64({ alg: 'EdDSA', typ: 'JWT', kid })}.${b64(claims)}`
  return `${input}.${sign(null, Buffer.from(input), key).toString('base64url')}`
}

const cfg: MetisEnrollConfig = {
  publicKeys: [PUBLIC],
  issuers: ['metis-identity/metis', 'metis-identity/metis-dev'],
  domains: ['example.test'],
  tenantId: TENANT,
  unverifiedIssuers: []
}

const verify = (token: string, c: MetisEnrollConfig = cfg, pkceVerifier = VERIFIER) =>
  verifyMetisEnrollToken(token, c, { now: NOW, pkceVerifier })

describe('metisEnrollConfigFromEnv', () => {
  const env = {
    ENROLL_METIS_PUBLIC_KEYS: PUBLIC,
    ENROLL_METIS_ISSUERS: 'metis-identity/metis, metis-identity/metis-dev',
    ENROLL_SSO_ALLOWED_DOMAINS: '@Example.test',
    ENROLL_SSO_TENANT_ID: TENANT.toUpperCase()
  }

  it('parses the Worker secrets', () => {
    expect(metisEnrollConfigFromEnv(env)).toEqual({
      publicKeys: [PUBLIC],
      issuers: ['metis-identity/metis', 'metis-identity/metis-dev'],
      domains: ['example.test'],
      tenantId: TENANT,
      unverifiedIssuers: []
    })
  })

  it('is null when no Métis secret is set, so the route keeps the Entra-only behaviour', () => {
    expect(metisEnrollConfigFromEnv({ ENROLL_SSO_ALLOWED_DOMAINS: 'example.test' })).toBeNull()
  })

  it('accepts degraded tokens only for named issuers that are also accepted issuers', () => {
    const one = metisEnrollConfigFromEnv({ ...env, ENROLL_METIS_ALLOW_UNVERIFIED: 'metis-identity/metis-dev' })
    expect(one !== 'malformed' && one?.unverifiedIssuers).toEqual(['metis-identity/metis-dev'])
    expect(metisEnrollConfigFromEnv({ ...env, ENROLL_METIS_ALLOW_UNVERIFIED: 'true' })).toBe('malformed')
  })

  it('treats the tenant as optional but refuses a malformed one', () => {
    const noTenant = metisEnrollConfigFromEnv({ ...env, ENROLL_SSO_TENANT_ID: undefined })
    expect(noTenant !== 'malformed' && noTenant?.tenantId).toBeNull()
    expect(metisEnrollConfigFromEnv({ ...env, ENROLL_SSO_TENANT_ID: 'mantu' })).toBe('malformed')
  })

  it.each([
    { ENROLL_METIS_PUBLIC_KEYS: undefined },
    { ENROLL_METIS_PUBLIC_KEYS: 'short' },
    { ENROLL_METIS_ISSUERS: '' },
    { ENROLL_METIS_ISSUERS: 'https://evil.example' },
    { ENROLL_SSO_ALLOWED_DOMAINS: '' },
    { ENROLL_SSO_ALLOWED_DOMAINS: 'not a domain' }
  ])('is malformed, never silently off, when a Métis secret is set but the set is unusable %o', (patch) => {
    expect(metisEnrollConfigFromEnv({ ...env, ...patch })).toBe('malformed')
  })
})

describe('looksLikeMetisToken', () => {
  it('routes on the header algorithm only', async () => {
    expect(looksLikeMetisToken(await mint())).toBe(true)
    expect(looksLikeMetisToken(`${b64({ alg: 'RS256', kid: 'k1' })}.e30.sig`)).toBe(false)
    expect(looksLikeMetisToken('')).toBe(false)
    expect(looksLikeMetisToken('%%%.a.b')).toBe(false)
  })
})

describe('verifyMetisEnrollToken', () => {
  it('returns the Entra-shaped result with a namespaced replay key', async () => {
    expect(await verify(await mint())).toEqual({
      ok: true,
      oid: 'user-id-1',
      email: 'sam.lee@example.test',
      tid: TENANT,
      aud: 'metis-operator',
      replayKey: 'metis:jti-0001'
    })
  })

  it('refuses a token presented without the verifier of the sign-in it was issued for', async () => {
    const token = await mint()
    expect(await verify(token, cfg, '')).toEqual({ ok: false, code: 'sso-invalid' })
    expect(await verify(token, cfg, 'another-verifier-0123456789-0123456789')).toEqual({
      ok: false,
      code: 'sso-invalid'
    })
  })

  it('refuses a desktop session token: enrolment needs the operator audience', async () => {
    expect(await verify(await mint({ aud: 'metis-desktop' }))).toEqual({ ok: false, code: 'sso-invalid' })
  })

  it('refuses a token older than ten minutes even if not expired', async () => {
    expect(await verify(await mint({ iat: NOW_SEC - 601, exp: NOW_SEC + 3600 }))).toEqual({
      ok: false,
      code: 'sso-stale'
    })
  })

  it('refuses a token dated in the future, which could outlive its single-use nonce', async () => {
    expect(await verify(await mint({ iat: NOW_SEC + 30 }))).toEqual({ ok: false, code: 'sso-invalid' })
  })

  it('maps tenant and domain refusals to the Entra codes', async () => {
    expect(await verify(await mint({ tid: 'aaaaaaaa-2222-4333-8444-555555555555' }))).toEqual({
      ok: false,
      code: 'sso-tenant'
    })
    expect(await verify(await mint({ email: 'sam@elsewhere.test' }))).toEqual({ ok: false, code: 'sso-domain' })
  })

  it('accepts a degraded-mode token only from an issuer allowed to send them', async () => {
    const prod = await mint({ trust: 'unverified' })
    const dev = await mint({ trust: 'unverified', iss: 'metis-identity/metis-dev' })
    expect(await verify(prod)).toEqual({ ok: false, code: 'sso-invalid' })
    const devOnly = { ...cfg, unverifiedIssuers: ['metis-identity/metis-dev'] }
    expect((await verify(dev, devOnly)).ok).toBe(true)
    expect(await verify(prod, devOnly)).toEqual({ ok: false, code: 'sso-invalid' })
  })

  it('refuses a token signed by a key the Worker does not trust', async () => {
    const other = generateKeyPairSync('ed25519')
    const raw = createPublicKey(other.privateKey).export({ format: 'jwk' }).x as string
    expect(await verify(await mint({}, other.privateKey, raw))).toEqual({ ok: false, code: 'sso-invalid' })
  })
})
