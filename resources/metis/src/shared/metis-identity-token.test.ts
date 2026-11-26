import { createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  METIS_AUDIENCE_DESKTOP,
  METIS_AUDIENCE_OPERATOR,
  metisKeyId,
  pkceChallenge,
  verifyMetisIdentityToken,
  type MetisIdentityVerifyOptions
} from './metis-identity-token'

const NOW = 1_800_000_000_000
const NOW_SEC = NOW / 1000
const TENANT = '11111111-2222-4333-8444-555555555555'
const ISSUER = 'metis-identity/metis-test'
const VERIFIER = 'a-pkce-verifier-that-is-long-enough-0123456789'

function keyPair(): { privateKey: KeyObject; raw: string } {
  const { privateKey } = generateKeyPairSync('ed25519')
  const raw = createPublicKey(privateKey).export({ format: 'jwk' }).x as string
  return { privateKey, raw }
}

const keyA = keyPair()
const keyB = keyPair()
const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')

async function mint(
  claims: Record<string, unknown>,
  opts: { key?: { privateKey: KeyObject; raw: string }; alg?: string; kid?: string } = {}
): Promise<string> {
  const key = opts.key ?? keyA
  const kid = opts.kid ?? (await metisKeyId(Buffer.from(key.raw, 'base64url')))
  const input = `${b64({ alg: opts.alg ?? 'EdDSA', typ: 'JWT', kid })}.${b64(claims)}`
  return `${input}.${sign(null, Buffer.from(input), key.privateKey).toString('base64url')}`
}

async function claims(overrides: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return {
    iss: ISSUER,
    aud: METIS_AUDIENCE_DESKTOP,
    sub: 'user-id-1',
    email: 'Sam.Lee@Example.test',
    name: 'Sam Lee',
    tid: TENANT,
    trust: 'proxy',
    pkce: await pkceChallenge(VERIFIER),
    iat: NOW_SEC - 30,
    exp: NOW_SEC + 3600,
    jti: 'jti-0001',
    ...overrides
  }
}

function opts(overrides: Partial<MetisIdentityVerifyOptions> = {}): MetisIdentityVerifyOptions {
  return {
    publicKeys: [keyA.raw],
    issuers: [ISSUER],
    audience: METIS_AUDIENCE_DESKTOP,
    domains: ['example.test'],
    tenantId: TENANT,
    allowUnverified: false,
    now: NOW,
    ...overrides
  }
}

describe('verifyMetisIdentityToken', () => {
  it('accepts a well-formed token and returns its claims with a lower-cased e-mail', async () => {
    const result = await verifyMetisIdentityToken(await mint(await claims()), opts({ pkceVerifier: VERIFIER }))
    expect(result).toEqual({
      ok: true,
      iss: ISSUER,
      sub: 'user-id-1',
      email: 'sam.lee@example.test',
      name: 'Sam Lee',
      tid: TENANT,
      trust: 'proxy',
      jti: 'jti-0001',
      iat: NOW_SEC - 30,
      exp: NOW_SEC + 3600
    })
  })

  it('accepts a token signed by any pinned key, so keys can rotate', async () => {
    const token = await mint(await claims(), { key: keyB })
    expect((await verifyMetisIdentityToken(token, opts({ publicKeys: [keyA.raw, keyB.raw] }))).ok).toBe(true)
  })

  it('refuses a token signed by a key that is not pinned', async () => {
    const token = await mint(await claims(), { key: keyB })
    expect(await verifyMetisIdentityToken(token, opts())).toEqual({ ok: false, code: 'invalid' })
  })

  it('refuses a token whose kid names a pinned key but whose signature is from another key', async () => {
    const kidA = await metisKeyId(Buffer.from(keyA.raw, 'base64url'))
    const token = await mint(await claims(), { key: keyB, kid: kidA })
    expect(await verifyMetisIdentityToken(token, opts())).toEqual({ ok: false, code: 'invalid' })
  })

  it('refuses any algorithm other than EdDSA', async () => {
    const token = await mint(await claims(), { alg: 'none' })
    expect(await verifyMetisIdentityToken(token, opts())).toEqual({ ok: false, code: 'invalid' })
  })

  it('refuses a token whose payload was changed after signing', async () => {
    const [head, , sig] = (await mint(await claims())).split('.')
    const forged = `${head}.${b64(await claims({ email: 'boss@example.test' }))}.${sig}`
    expect(await verifyMetisIdentityToken(forged, opts())).toEqual({ ok: false, code: 'invalid' })
  })

  it.each(['', 'a.b', 'a.b.c.d', 'not a token', 'x'.repeat(9000)])('refuses malformed input %#', async (token) => {
    expect(await verifyMetisIdentityToken(token, opts())).toEqual({ ok: false, code: 'invalid' })
  })

  it('refuses another issuer or another audience', async () => {
    expect(await verifyMetisIdentityToken(await mint(await claims({ iss: 'metis-identity/other' })), opts())).toEqual({
      ok: false,
      code: 'invalid'
    })
    const operatorToken = await mint(await claims({ aud: METIS_AUDIENCE_OPERATOR }))
    expect(await verifyMetisIdentityToken(operatorToken, opts())).toEqual({ ok: false, code: 'invalid' })
  })

  it('refuses an expired token, and one older than the caller maximum age', async () => {
    const expired = await mint(await claims({ iat: NOW_SEC - 7200, exp: NOW_SEC - 1 }))
    expect(await verifyMetisIdentityToken(expired, opts())).toEqual({ ok: false, code: 'stale' })
    const old = await mint(await claims({ iat: NOW_SEC - 601 }))
    expect(await verifyMetisIdentityToken(old, opts({ maxAgeSec: 600 }))).toEqual({ ok: false, code: 'stale' })
    expect((await verifyMetisIdentityToken(old, opts())).ok).toBe(true)
  })

  it('refuses a token issued in the future beyond the clock skew', async () => {
    const future = await mint(await claims({ iat: NOW_SEC + 120, exp: NOW_SEC + 3600 }))
    expect(await verifyMetisIdentityToken(future, opts())).toEqual({ ok: false, code: 'invalid' })
  })

  it('refuses another tenant and an e-mail outside the allowed domains', async () => {
    const otherTenant = await mint(await claims({ tid: 'aaaaaaaa-2222-4333-8444-555555555555' }))
    expect(await verifyMetisIdentityToken(otherTenant, opts())).toEqual({ ok: false, code: 'tenant' })
    const otherDomain = await mint(await claims({ email: 'sam@elsewhere.test' }))
    expect(await verifyMetisIdentityToken(otherDomain, opts())).toEqual({ ok: false, code: 'domain' })
  })

  it('refuses a degraded-mode token unless the caller allows it', async () => {
    const token = await mint(await claims({ trust: 'unverified' }))
    expect(await verifyMetisIdentityToken(token, opts())).toEqual({ ok: false, code: 'unverified' })
    const allowed = await verifyMetisIdentityToken(token, opts({ allowUnverified: true }))
    expect(allowed.ok && allowed.trust).toBe('unverified')
  })

  it('refuses an unknown trust value', async () => {
    const token = await mint(await claims({ trust: 'yes' }))
    expect(await verifyMetisIdentityToken(token, opts({ allowUnverified: true }))).toEqual({
      ok: false,
      code: 'invalid'
    })
  })

  it('refuses a token bound to another sign-in when a PKCE verifier is given', async () => {
    const token = await mint(await claims())
    expect(await verifyMetisIdentityToken(token, opts({ pkceVerifier: 'some-other-verifier' }))).toEqual({
      ok: false,
      code: 'binding'
    })
    const unbound = await mint(await claims({ pkce: undefined }))
    expect(await verifyMetisIdentityToken(unbound, opts({ pkceVerifier: VERIFIER }))).toEqual({
      ok: false,
      code: 'binding'
    })
  })

  it('computes the RFC 7636 S256 challenge', async () => {
    // RFC 7636 appendix B test vector.
    expect(await pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'
    )
  })
})
