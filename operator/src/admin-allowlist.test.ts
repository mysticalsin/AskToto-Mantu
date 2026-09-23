import { createSign, generateKeyPairSync } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deriveSessionSecret, mintSessionToken, resolveAdminIdentity, type AdminEnv } from './access'
import { handleRequest, type Env } from './index'
import { memoryStore } from './store'
import { TEST_PROMPT_KEY, TEST_TEAM_DOMAIN } from './test-fixtures'

const NOW = 1_725_000_000_000
const FIRST = 'admin.one@example.test'
const SECOND = 'admin.two@example.test'
const ALLOWLIST = ` ${FIRST.toUpperCase()} , ${SECOND} `

function env(overrides: Partial<AdminEnv> = {}): AdminEnv {
  return {
    TEAM_DOMAIN: TEST_TEAM_DOMAIN,
    OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
    OPERATOR_ADMIN_EMAILS: ALLOWLIST,
    ...overrides
  }
}

function access(email: string) {
  return { getIdentity: async () => ({ email }) }
}

describe('MQA-377 operator admin allowlist binding', () => {
  it('accepts only whole, normalized email matches from the configured secret', async () => {
    const request = new Request('https://operator.test/')
    expect(await resolveAdminIdentity(request, { access: access('  ADMIN.ONE@EXAMPLE.TEST  ') }, env(), NOW)).toEqual({
      status: 'ok', email: FIRST
    })
    expect(await resolveAdminIdentity(request, { access: access(SECOND) }, env(), NOW)).toEqual({
      status: 'ok', email: SECOND
    })
    expect(await resolveAdminIdentity(request, { access: access(`${FIRST}.evil`) }, env(), NOW)).toEqual({
      status: 'denied'
    })
  })

  it('fails closed when the binding is missing, empty, or malformed', async () => {
    const request = new Request('https://operator.test/')
    for (const raw of [undefined, '', ' ', `${FIRST},`, `${FIRST},*@example.test`]) {
      const result = await resolveAdminIdentity(request, { access: access(FIRST) }, env({ OPERATOR_ADMIN_EMAILS: raw }), NOW)
      expect(result.status, JSON.stringify(raw)).toBe('misconfigured')
    }
  })

  it('returns 503 for console and admin HTTP routes when the binding is absent', async () => {
    const configured = env({ OPERATOR_ADMIN_EMAILS: undefined }) as Env
    for (const path of ['/', '/v1/admin/dashboard']) {
      const response = await handleRequest(
        new Request(`https://operator.test${path}`), configured,
        { access: access(FIRST) }, { store: memoryStore(), now: NOW }
      )
      expect(response.status, path).toBe(503)
    }
  })

  it('applies the binding to an Access JWT fallback, not only getIdentity', async () => {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const jwk = { ...(pair.publicKey.export({ format: 'jwk' }) as JsonWebKey), kid: 'admin-test', alg: 'RS256' }
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ keys: [jwk] })))
    const aud = 'admin-aud'
    const nowSec = Math.floor(NOW / 1000)
    const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const header = b64({ alg: 'RS256', kid: 'admin-test' })
    const body = b64({ aud, email: FIRST.toUpperCase(), iss: TEST_TEAM_DOMAIN, exp: nowSec + 60 })
    const signature = createSign('RSA-SHA256').update(`${header}.${body}`).sign(pair.privateKey).toString('base64url')
    const request = new Request('https://operator.test/', {
      headers: { 'cf-access-jwt-assertion': `${header}.${body}.${signature}` }
    })
    expect(await resolveAdminIdentity(request, {}, env({ POLICY_AUD: aud }), NOW)).toEqual({ status: 'ok', email: FIRST })
  })

  it('rechecks the binding for a signed session, including after an admin is removed', async () => {
    const configured = env()
    const secret = await deriveSessionSecret(configured)
    expect(secret).toBeTruthy()
    const token = await mintSessionToken(FIRST, NOW, secret!)
    const request = new Request('https://operator.test/v1/admin/dashboard', {
      headers: { authorization: `Bearer ${token}` }
    })
    expect(await resolveAdminIdentity(request, {}, configured, NOW)).toEqual({
      status: 'ok', email: FIRST, sessionIat: NOW
    })
    expect(await resolveAdminIdentity(request, {}, env({ OPERATOR_ADMIN_EMAILS: SECOND }), NOW)).toEqual({
      status: 'none'
    })
  })

  afterEach(() => vi.unstubAllGlobals())
})
