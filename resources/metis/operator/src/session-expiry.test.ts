import { createSign, generateKeyPairSync } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { mintSessionToken, SESSION_COOKIE, verifySessionToken } from './access'
import { handleRequest, type Env } from './index'
import { memoryStore } from './store'
import { TEST_ADMIN_EMAILS, TEST_INGEST_SECRET, TEST_PROMPT_KEY, TEST_VAULT_KEY } from './test-fixtures'

const NOW = 1_725_000_000_000
const HOUR_MS = 60 * 60 * 1000
const SESSION_TTL_MS = 12 * HOUR_MS
const SESSION_SECRET = 'synthetic-operator-session-secret'
const ACCESS_TEAM_DOMAIN = 'https://session-expiry-test.cloudflareaccess.com'
const ACCESS_AUD = 'session-expiry-test-audience'
const sessionIat = NOW - 2 * HOUR_MS

function sessionEnv(): Env {
  return {
    OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET,
    OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
    OPERATOR_SESSION_SECRET: SESSION_SECRET,
    ADMIN_EMAILS: TEST_ADMIN_EMAILS,
    OPERATOR_SKILL_PRIVATE_KEY: 'unused',
    OPERATOR_VAULT_KEY: TEST_VAULT_KEY,
    TEAM_DOMAIN: ACCESS_TEAM_DOMAIN,
    POLICY_AUD: ACCESS_AUD
  }
}

async function existingSession(iat = sessionIat): Promise<string> {
  return mintSessionToken('owner@example.test', iat, SESSION_SECRET)
}

async function request(
  path: string,
  headers: Record<string, string>,
  now: number,
  access?: { getIdentity: () => Promise<{ email: string }> }
): Promise<Response> {
  return handleRequest(
    new Request(`https://operator.test${path}`, { headers }),
    sessionEnv(),
    access ? { access } : {},
    { store: memoryStore(), now }
  )
}

const ownerAccess = { getIdentity: async () => ({ email: 'owner@example.test' }) }

function mintAccessJwt(now: number, exp: number, kid: string): { token: string; jwk: JsonWebKey & { kid: string } } {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = { ...(pair.publicKey.export({ format: 'jwk' }) as JsonWebKey), kid }
  const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
  const header = encode({ alg: 'RS256', kid: jwk.kid })
  const payload = encode({
    aud: ACCESS_AUD,
    email: 'owner@example.test',
    exp,
    iss: ACCESS_TEAM_DOMAIN,
    iat: Math.floor(now / 1000) - 60
  })
  const signature = createSign('RSA-SHA256').update(`${header}.${payload}`).sign(pair.privateKey).toString('base64url')
  return { token: `${header}.${payload}.${signature}`, jwk }
}

describe('Operator app sessions have an absolute 12-hour lifetime', () => {
  it('preserves the original issue time through a rolling /session cookie and Bearer chain', async () => {
    const originalToken = await existingSession()
    const checkpoints = [
      { now: sessionIat + HOUR_MS + 1, transport: 'cookie' },
      { now: sessionIat + 2 * HOUR_MS + 1, transport: 'bearer' },
      { now: sessionIat + 11 * HOUR_MS + 1, transport: 'cookie' }
    ] as const
    for (const checkpoint of checkpoints) {
      const headers =
        checkpoint.transport === 'cookie'
          ? { cookie: `${SESSION_COOKIE}=${encodeURIComponent(originalToken)}` }
          : { authorization: `Bearer ${originalToken}` }
      const res = await request('/session', { ...headers, 'x-metis-session-fresh': 'true' }, checkpoint.now)
      const verified = await verifySessionToken(originalToken, SESSION_SECRET, checkpoint.now, sessionEnv())
      const body = (await res.json()) as { ok?: boolean; session?: unknown }

      expect(res.status).toBe(200)
      expect(res.headers.get('X-Metis-Session')).toBeNull()
      expect(res.headers.get('Set-Cookie')).toBeNull()
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(body).toEqual({ ok: true })
      expect(body).not.toHaveProperty('session')
      expect(verified).toEqual({ email: 'owner@example.test', iat: sessionIat })
    }
  })

  it('accepts a cookie session one millisecond before expiry and rejects it at exactly 12 hours', async () => {
    const token = await existingSession()
    const cookie = `${SESSION_COOKIE}=${encodeURIComponent(token)}`
    const beforeExpiry = await request('/v1/admin/health.json', { cookie }, sessionIat + SESSION_TTL_MS - 1)
    expect(beforeExpiry.status).toBe(200)
    expect(beforeExpiry.headers.get('X-Metis-Session')).toBeNull()

    const atExpiry = await request('/v1/admin/health.json', { cookie }, sessionIat + SESSION_TTL_MS)
    expect(atExpiry.status).toBe(401)
    expect(atExpiry.headers.get('X-Metis-Session')).toBeNull()
  })

  it('accepts a Bearer session one millisecond before expiry and rejects it at exactly 12 hours', async () => {
    const token = await existingSession()
    const authorization = `Bearer ${token}`
    const beforeExpiry = await request('/v1/admin/health.json', { authorization }, sessionIat + SESSION_TTL_MS - 1)
    expect(beforeExpiry.status).toBe(200)
    expect(beforeExpiry.headers.get('X-Metis-Session')).toBeNull()

    const atExpiry = await request('/v1/admin/health.json', { authorization }, sessionIat + SESSION_TTL_MS)
    expect(atExpiry.status).toBe(401)
    expect(atExpiry.headers.get('X-Metis-Session')).toBeNull()
  })

  it('falls back from invalid or expired Access JWTs without extending the app session deadline', async () => {
    const token = await existingSession()
    const checkpoint = sessionIat + SESSION_TTL_MS - 1
    const expiredAccess = mintAccessJwt(checkpoint, Math.floor(checkpoint / 1000) - 1, 'expired-session-test')
    const liveAccess = mintAccessJwt(checkpoint, Math.floor(checkpoint / 1000) + 60, 'live-session-test')
    const [header = '', payload = '', signature = ''] = liveAccess.token.split('.')
    const signatureBytes = Buffer.from(signature, 'base64url')
    signatureBytes[0] = (signatureBytes[0] ?? 0) ^ 1
    const invalidSignatureJwt = `${header}.${payload}.${signatureBytes.toString('base64url')}`
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ keys: [expiredAccess.jwk, liveAccess.jwk] }))
    )

    try {
      for (const accessJwt of [expiredAccess.token, invalidSignatureJwt]) {
        const headers = {
          cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
          'cf-access-jwt-assertion': accessJwt
        }
        const beforeExpiry = await request('/session', headers, checkpoint)
        expect(beforeExpiry.status).toBe(200)
        expect(beforeExpiry.headers.get('X-Metis-Session')).toBeNull()
        expect(beforeExpiry.headers.get('Set-Cookie')).toBeNull()
        expect(await beforeExpiry.json()).toEqual({ ok: true })

        const atExpiry = await request('/session', headers, sessionIat + SESSION_TTL_MS)
        expect(atExpiry.status).toBe(401)
        expect(atExpiry.headers.get('X-Metis-Session')).toBeNull()
        expect(atExpiry.headers.get('Set-Cookie')).toBeNull()
      }
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('lets a freshly verified allowlisted Access identity mint a new 12-hour session', async () => {
    const oldToken = await existingSession()
    const renewedAt = sessionIat + SESSION_TTL_MS
    const res = await request(
      '/',
      { cookie: `${SESSION_COOKIE}=${encodeURIComponent(oldToken)}` },
      renewedAt,
      ownerAccess
    )
    const cookie = res.headers.get('Set-Cookie') || ''
    const pair = cookie.split(';')[0] || ''
    const token = decodeURIComponent(pair.slice(pair.indexOf('=') + 1))
    const verified = await verifySessionToken(token, SESSION_SECRET, renewedAt, sessionEnv())

    expect(res.status).toBe(200)
    expect(res.headers.get('X-Metis-Session')).toBeNull()
    expect(token).not.toBe(oldToken)
    expect(verified).toEqual({ email: 'owner@example.test', iat: renewedAt })
    expect(cookie).toContain(`${SESSION_COOKIE}=`)
    expect(cookie).toContain('Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=43200')
    expect(res.headers.get('cache-control')).toBe('no-store')
  })
})
