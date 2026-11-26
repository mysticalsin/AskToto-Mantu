import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  METIS_AUDIENCE_DESKTOP,
  METIS_AUDIENCE_OPERATOR,
  pkceChallenge,
  verifyMetisIdentityToken
} from '../../../src/shared/metis-identity-token'
import { readConfig } from '../src/config.mjs'
import { createHandler, forwardedIdentity } from '../src/handler.mjs'
import { parseSecrets, secretsLoader } from '../src/secrets.mjs'

const NOW = 1_800_000_000_000
const TENANT = '11111111-2222-4333-8444-555555555555'
const PROXY_SECRET = 'p'.repeat(40)
const VERIFIER = 'a-pkce-verifier-that-is-long-enough-0123456789'
const STATE = 'state-0123456789abcdef'

const pem = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()

function env(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    APP_ENVIRONMENT: 'dev',
    APP_SLUG: 'metis-dev',
    APP_BASE_PATH: '/run/metis-dev/',
    METIS_ALLOWED_DOMAINS: 'example.test',
    METIS_TRUST_MODE: 'proxy',
    ...overrides
  }
}

function handler(trustMode: 'proxy' | 'unverified', secrets = parseSecrets({ signingKeyPem: pem, tenantId: TENANT, proxySecret: PROXY_SECRET }, trustMode)) {
  const config = readConfig(env({ METIS_TRUST_MODE: trustMode }))
  return {
    config,
    secrets,
    handle: createHandler({ config, landingHtml: '<h1>Métis</h1>', loadSecrets: async () => secrets, now: () => NOW })
  }
}

const userHeaders = {
  'x-forwarded-user-email': 'Sam.Lee@Example.test',
  'x-forwarded-user-name': 'Sam Lee',
  'x-forwarded-user-id': 'user-id-1'
}

async function startUrl(overrides: Record<string, string> = {}): Promise<string> {
  const q = new URLSearchParams({ state: STATE, challenge: await pkceChallenge(VERIFIER), port: '51234', ...overrides })
  return `/run/metis-dev/auth/desktop/start?${q}`
}

function formValue(body: string, name: string): string {
  const m = new RegExp(`name="${name}" value="([^"]*)"`).exec(body)
  if (!m) throw new Error(`no ${name} in page`)
  return m[1]
}

describe('readConfig', () => {
  it('derives the issuer from the registered slug and normalises the base path', () => {
    const config = readConfig(env({ APP_BASE_PATH: '/run/metis-dev' }))
    expect(config.issuer).toBe('metis-identity/metis-dev')
    expect(config.basePath).toBe('/run/metis-dev/')
  })

  it('refuses degraded trust mode outside dev', () => {
    expect(() => readConfig(env({ APP_ENVIRONMENT: 'prod', APP_SLUG: 'metis', METIS_TRUST_MODE: 'unverified' }))).toThrow(
      /dev only/
    )
  })

  it('refuses a missing or malformed domain list', () => {
    expect(() => readConfig(env({ METIS_ALLOWED_DOMAINS: '' }))).toThrow(/METIS_ALLOWED_DOMAINS/)
    expect(() => readConfig(env({ METIS_ALLOWED_DOMAINS: 'not a domain' }))).toThrow(/METIS_ALLOWED_DOMAINS/)
  })
})

describe('parseSecrets', () => {
  it('requires an Ed25519 key, a GUID tenant and, in proxy mode, a long proxy secret', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
    expect(() => parseSecrets({ signingKeyPem: rsa, tenantId: TENANT, proxySecret: PROXY_SECRET }, 'proxy')).toThrow(/Ed25519/)
    expect(() => parseSecrets({ signingKeyPem: pem, tenantId: 'mantu', proxySecret: PROXY_SECRET }, 'proxy')).toThrow(/GUID/)
    expect(() => parseSecrets({ signingKeyPem: pem, tenantId: TENANT, proxySecret: 'short' }, 'proxy')).toThrow(/proxy-secret/)
    expect(parseSecrets({ signingKeyPem: pem, tenantId: TENANT, proxySecret: null }, 'unverified').proxySecret).toBeNull()
  })
})

describe('secretsLoader', () => {
  it('retries a failed load only after a minute, never on a timer', async () => {
    let clock = 0
    let calls = 0
    const load = secretsLoader({
      trustMode: 'unverified',
      now: () => clock,
      readSecret: async (name: string) => {
        calls++
        if (clock < 60_000) return null
        return name === 'metis-identity-signing-key' ? pem : TENANT
      }
    })
    expect(await load()).toBeNull()
    const afterFirst = calls
    clock = 30_000
    expect(await load()).toBeNull()
    expect(calls).toBe(afterFirst)
    clock = 60_000
    expect(await load()).not.toBeNull()
  })
})

describe('forwardedIdentity', () => {
  it('reads and normalises the three VibeApps headers', () => {
    expect(forwardedIdentity(userHeaders, ['example.test'])).toEqual({
      ok: true,
      identity: { email: 'sam.lee@example.test', id: 'user-id-1', name: 'Sam Lee' }
    })
  })

  it('refuses missing headers, duplicated headers and other domains', () => {
    expect(forwardedIdentity({}, ['example.test'])).toEqual({ ok: false, reason: 'missing' })
    expect(forwardedIdentity({ ...userHeaders, 'x-forwarded-user-email': ['a@example.test', 'b@example.test'] }, ['example.test'])).toEqual({
      ok: false,
      reason: 'missing'
    })
    expect(forwardedIdentity({ ...userHeaders, 'x-forwarded-user-email': 'sam@elsewhere.test' }, ['example.test'])).toEqual({
      ok: false,
      reason: 'domain'
    })
  })
})

describe('createHandler', () => {
  it('serves the landing page and health check with or without the base path', async () => {
    const { handle } = handler('proxy')
    for (const url of ['/run/metis-dev/', '/']) {
      const res = await handle({ method: 'GET', url, headers: {} })
      expect(res.status).toBe(200)
      expect(res.body).toContain('Métis')
    }
    expect((await handle({ method: 'GET', url: '/run/metis-dev/healthz', headers: {} })).status).toBe(200)
    expect((await handle({ method: 'GET', url: '/healthz', headers: {} })).status).toBe(200)
  })

  it('answers 404 for unknown paths and 405 for writes', async () => {
    const { handle } = handler('proxy')
    expect((await handle({ method: 'GET', url: '/run/metis-dev/nope', headers: {} })).status).toBe(404)
    expect((await handle({ method: 'POST', url: await startUrl(), headers: userHeaders })).status).toBe(405)
  })

  it.each([
    { state: 'short' },
    { challenge: 'not-a-challenge' },
    { port: '80' },
    { port: '70000' },
    { port: 'abc' }
  ])('refuses invalid sign-in parameters %o', async (bad) => {
    const { handle } = handler('proxy')
    const res = await handle({ method: 'GET', url: await startUrl(bad), headers: { ...userHeaders, 'x-metis-proxy-secret': PROXY_SECRET } })
    expect(res.status).toBe(400)
  })

  it('in proxy mode refuses a request without the proxy secret, even with user headers', async () => {
    const { handle } = handler('proxy')
    expect((await handle({ method: 'GET', url: await startUrl(), headers: userHeaders })).status).toBe(403)
    const wrong = await handle({ method: 'GET', url: await startUrl(), headers: { ...userHeaders, 'x-metis-proxy-secret': 'q'.repeat(40) } })
    expect(wrong.status).toBe(403)
  })

  it('refuses a request without the user headers, and a user outside the allowed domains', async () => {
    const { handle } = handler('unverified')
    expect((await handle({ method: 'GET', url: await startUrl(), headers: {} })).status).toBe(401)
    const outsider = await handle({
      method: 'GET',
      url: await startUrl(),
      headers: { ...userHeaders, 'x-forwarded-user-email': 'sam@elsewhere.test' }
    })
    expect(outsider.status).toBe(403)
  })

  it('answers 503 while secrets are not loaded', async () => {
    const config = readConfig(env())
    const handle = createHandler({ config, landingHtml: '', loadSecrets: async () => null, now: () => NOW })
    const res = await handle({ method: 'GET', url: await startUrl(), headers: userHeaders })
    expect(res.status).toBe(503)
    expect(res.headers['Retry-After']).toBe('60')
  })

  it('posts a session token and an enrolment token to the loopback port, verifiable by the shared verifier', async () => {
    const { handle, secrets } = handler('proxy')
    const res = await handle({ method: 'GET', url: await startUrl(), headers: { ...userHeaders, 'x-metis-proxy-secret': PROXY_SECRET } })
    expect(res.status).toBe(200)
    expect(res.headers['Cache-Control']).toBe('no-store')
    expect(res.headers['Content-Security-Policy']).toContain('form-action http://127.0.0.1:51234/callback')
    expect(res.body).toContain('action="http://127.0.0.1:51234/callback"')
    expect(res.body).toContain('sam.lee@example.test')
    expect(formValue(res.body, 'state')).toBe(STATE)

    const common = {
      publicKeys: [secrets.publicKeyRaw],
      issuers: ['metis-identity/metis-dev'],
      domains: ['example.test'],
      tenantId: TENANT,
      allowUnverified: false,
      now: NOW,
      pkceVerifier: VERIFIER
    }
    const session = await verifyMetisIdentityToken(formValue(res.body, 'token'), { ...common, audience: METIS_AUDIENCE_DESKTOP })
    expect(session).toMatchObject({ ok: true, email: 'sam.lee@example.test', sub: 'user-id-1', trust: 'proxy', tid: TENANT })
    expect(session.ok && session.exp - session.iat).toBe(7 * 24 * 60 * 60)

    const enrollment = await verifyMetisIdentityToken(formValue(res.body, 'enrollment'), {
      ...common,
      audience: METIS_AUDIENCE_OPERATOR,
      maxAgeSec: 600
    })
    expect(enrollment).toMatchObject({ ok: true, trust: 'proxy' })
    expect(enrollment.ok && enrollment.exp - enrollment.iat).toBe(600)
    expect(session.ok && enrollment.ok && session.jti).not.toBe(enrollment.ok && enrollment.jti)
  })

  it('in degraded mode marks every token unverified, so a strict verifier refuses it', async () => {
    const { handle, secrets } = handler('unverified')
    const res = await handle({ method: 'GET', url: await startUrl(), headers: userHeaders })
    expect(res.status).toBe(200)
    const token = formValue(res.body, 'token')
    const strict = {
      publicKeys: [secrets.publicKeyRaw],
      issuers: ['metis-identity/metis-dev'],
      audience: METIS_AUDIENCE_DESKTOP,
      domains: ['example.test'],
      tenantId: TENANT,
      allowUnverified: false,
      now: NOW
    }
    expect(await verifyMetisIdentityToken(token, strict)).toEqual({ ok: false, code: 'unverified' })
    expect(await verifyMetisIdentityToken(token, { ...strict, allowUnverified: true })).toMatchObject({ ok: true, trust: 'unverified' })
  })

  it('never submits the tokens by itself: a person must click, on a page that cannot be framed', async () => {
    const { handle } = handler('unverified')
    const res = await handle({ method: 'GET', url: await startUrl(), headers: userHeaders })
    expect(res.body).not.toMatch(/<script/i)
    expect(res.body).toContain('<button type="submit">')
    const csp = res.headers['Content-Security-Policy']
    expect(csp).not.toContain('script-src')
    expect(csp).toContain("frame-ancestors 'none'")
    expect(res.headers['X-Frame-Options']).toBe('DENY')
  })

  it('escapes the account shown on the hand-off page', async () => {
    const { handle } = handler('unverified')
    const res = await handle({
      method: 'GET',
      url: await startUrl(),
      headers: { ...userHeaders, 'x-forwarded-user-email': '<img>@example.test' }
    })
    expect(res.status).toBe(200)
    expect(res.body).not.toContain('<img>')
    expect(res.body).toContain('&lt;img&gt;@example.test')
  })
})
