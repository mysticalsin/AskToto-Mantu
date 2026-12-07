import { describe, expect, it } from 'vitest'
import { deriveSessionSecret, mintSessionToken, SESSION_COOKIE, verifySessionToken } from './access'
import { handleRequest, type Env } from './index'
import { memoryStore } from './store'
import { migratedDb, sqliteD1 } from './test-d1'
import { TEST_ADMIN_EMAILS, TEST_INGEST_SECRET, TEST_PROMPT_KEY } from './test-fixtures'

const NOW = 1_725_000_000_000
const OWNER = 'owner@example.test'
const EXPLICIT = 'fixture-session-secret'
const NOTICE = 'session secret not set'
const HEALTH_KEYS = [
  'builtAt',
  'configured',
  'd1',
  'env',
  'lastCronAt',
  'lastIngestAt',
  'ok',
  'schema',
  'service',
  'version'
]

function env(overrides: Partial<Env> = {}): Env {
  return {
    OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET,
    OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
    OPERATOR_SKILL_PRIVATE_KEY: 'unused',
    ADMIN_EMAILS: TEST_ADMIN_EMAILS,
    ...overrides
  }
}

const ownerAccess = { getIdentity: async () => ({ email: OWNER }) }

async function readJson(res: Response): Promise<{ status: number; text: string; body: Record<string, unknown> }> {
  const text = await res.text()
  return { status: res.status, text, body: JSON.parse(text) as Record<string, unknown> }
}

async function healthOf(e: Env, store = memoryStore()) {
  const res = await handleRequest(new Request('https://operator.test/health'), e, {}, { store, now: NOW })
  return readJson(res)
}

async function sessionOf(e: Env) {
  const res = await handleRequest(new Request('https://operator.test/session'), e, { access: ownerAccess }, {
    store: memoryStore(),
    now: NOW
  })
  const parsed = await readJson(res)
  return { ...parsed, cookie: res.headers.get('set-cookie') }
}

function withoutNotice(body: Record<string, unknown>): Record<string, unknown> {
  const { sessionSecretNotice: _notice, ...rest } = body
  return rest
}

describe('MF-45 Operator session secret readiness (option A)', () => {
  it.each([undefined, 'production', 'dev', 'staging', 'test'])(
    'OPERATOR_ENV=%s reports the missing secret and still signs',
    async (operatorEnv) => {
      const e = env({ OPERATOR_ENV: operatorEnv })
      const withSecret = env({ OPERATOR_ENV: operatorEnv, OPERATOR_SESSION_SECRET: EXPLICIT })
      const health = await healthOf(e)
      const unchanged = await healthOf(withSecret)
      expect(health.status).toBe(200)
      expect(health.status).toBe(unchanged.status)
      expect(health.body.ok).toBe(true)
      expect(health.body.ok).toBe(unchanged.body.ok)
      expect(health.body.configured).toBe(true)
      expect(health.body.sessionSecretNotice).toBe(NOTICE)
      expect(health.text).not.toContain(TEST_PROMPT_KEY)
      expect(withoutNotice(health.body)).toEqual(withoutNotice(unchanged.body))
      expect(Object.keys(unchanged.body).sort()).toEqual(HEALTH_KEYS)

      const derived = await deriveSessionSecret(e)
      expect(derived).toMatch(/^[0-9a-f]{64}$/)
      expect(derived).not.toBe(TEST_PROMPT_KEY)
      const session = await sessionOf(e)
      expect(session.status).toBe(200)
      expect(session.cookie).toContain(`${SESSION_COOKIE}=`)
      expect(session.text).not.toContain(TEST_PROMPT_KEY)
      expect(await verifySessionToken(String(session.body.session), derived, NOW, e)).toEqual({
        email: OWNER,
        iat: NOW
      })
    }
  )

  it.each(['', ' ', '\t', '\n', ' \t ', '\r\n', '\u00a0'])(
    'treats a blank OPERATOR_SESSION_SECRET (%j) as unset and still signs',
    async (secret) => {
      const e = env({ OPERATOR_SESSION_SECRET: secret })
      const health = await healthOf(e)
      expect(health.body.sessionSecretNotice).toBe(NOTICE)
      expect(health.text).not.toContain(TEST_PROMPT_KEY)
      const derived = await deriveSessionSecret(e)
      const fromPrompt = await deriveSessionSecret({ OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY })
      expect(derived).toBe(fromPrompt)
      const session = await sessionOf(e)
      expect(session.cookie).toContain(`${SESSION_COOKIE}=`)
      expect(await verifySessionToken(String(session.body.session), derived, NOW, e)).toEqual({
        email: OWNER,
        iat: NOW
      })
    }
  )

  it('stays live at the migration head when the session secret is missing', async () => {
    const e = env({ DB: sqliteD1(migratedDb()) })
    const res = await handleRequest(new Request('https://operator.test/health'), e, {})
    const health = await readJson(res)
    expect(health.status).toBe(200)
    expect(health.body).toMatchObject({ ok: true, d1: 'ok', schema: 'ok' })
    expect(health.body.sessionSecretNotice).toBe(NOTICE)
    expect(health.text).not.toContain(TEST_PROMPT_KEY)
  })

  it('stays degraded when a migration-head table is missing, with or without the secret', async () => {
    const db = migratedDb()
    db.exec('DROP TABLE operator_settings')
    const missing = await readJson(
      await handleRequest(new Request('https://operator.test/health'), env({ DB: sqliteD1(db) }), {})
    )
    const set = await readJson(
      await handleRequest(
        new Request('https://operator.test/health'),
        env({ DB: sqliteD1(db), OPERATOR_SESSION_SECRET: EXPLICIT }),
        {}
      )
    )
    expect(missing.status).toBe(503)
    expect(set.status).toBe(503)
    expect(missing.body.ok).toBe(false)
    expect(set.body.ok).toBe(false)
    expect(missing.body.schema).toEqual(['operator_settings'])
    expect(set.body.schema).toEqual(['operator_settings'])
    expect(missing.body.sessionSecretNotice).toBe(NOTICE)
    expect(set.body.sessionSecretNotice).toBeUndefined()
    expect(missing.text).not.toContain(TEST_PROMPT_KEY)
    expect(set.text).not.toContain(EXPLICIT)
  })

  it('reports the notice on unbound health without a new refusal', async () => {
    const missing = await readJson(await handleRequest(new Request('https://operator.test/health'), env(), {}))
    const set = await readJson(
      await handleRequest(
        new Request('https://operator.test/health'),
        env({ OPERATOR_SESSION_SECRET: EXPLICIT }),
        {}
      )
    )
    expect(missing.status).toBe(503)
    expect(set.status).toBe(missing.status)
    expect(missing.body.ok).toBe(false)
    expect(missing.body.d1).toBe('unbound')
    expect(set.body.ok).toBe(missing.body.ok)
    expect(set.body.d1).toBe(missing.body.d1)
    expect(missing.body.sessionSecretNotice).toBe(NOTICE)
    expect(set.body.sessionSecretNotice).toBeUndefined()
    expect(missing.text).not.toContain(TEST_PROMPT_KEY)
    expect(set.text).not.toContain(EXPLICIT)
  })

  it('still signs from a non-base64 prompt key and reports the missing secret', async () => {
    const promptKey = 'not-valid-base64!!!'
    const e = env({ OPERATOR_PROMPT_KEY: promptKey })
    const health = await healthOf(e)
    expect(health.body.sessionSecretNotice).toBe(NOTICE)
    expect(health.text).not.toContain(promptKey)
    const derived = await deriveSessionSecret(e)
    expect(derived).toMatch(/^[0-9a-f]{64}$/)
    const session = await sessionOf(e)
    expect(await verifySessionToken(String(session.body.session), derived, NOW, e)).toEqual({
      email: OWNER,
      iat: NOW
    })
  })

  it('reports the notice when neither secret is set and does not mint a cookie', async () => {
    const e = env({ OPERATOR_PROMPT_KEY: '', OPERATOR_SESSION_SECRET: '' })
    const health = await healthOf(e)
    expect(health.status).toBe(200)
    expect(health.body.ok).toBe(true)
    expect(health.body.sessionSecretNotice).toBe(NOTICE)
    expect(await deriveSessionSecret(e)).toBeUndefined()
    const session = await sessionOf(e)
    expect(session.status).toBe(200)
    expect(session.cookie).toBeNull()
    expect(session.body.session).toBeUndefined()
    expect(session.body.ok).toBe(true)
  })

  it('uses an explicit OPERATOR_SESSION_SECRET unchanged', async () => {
    const e = env({ OPERATOR_SESSION_SECRET: EXPLICIT })
    expect(await deriveSessionSecret(e)).toBe(EXPLICIT)
    const derivedOnly = await deriveSessionSecret({ OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY })
    expect(derivedOnly).not.toBe(EXPLICIT)
    expect(derivedOnly).toMatch(/^[0-9a-f]{64}$/)
    const health = await healthOf(e)
    expect(health.body.sessionSecretNotice).toBeUndefined()
    expect(Object.keys(health.body).sort()).toEqual(HEALTH_KEYS)
    expect(health.text).not.toContain(EXPLICIT)
    expect(health.text).not.toContain(TEST_PROMPT_KEY)
    const session = await sessionOf(e)
    expect(session.cookie).toContain(`${SESSION_COOKIE}=`)
    expect(session.text).not.toContain(EXPLICIT)
    expect(await verifySessionToken(String(session.body.session), EXPLICIT, NOW, e)).toEqual({
      email: OWNER,
      iat: NOW
    })
    expect(await verifySessionToken(String(session.body.session), derivedOnly, NOW, e)).toBeNull()
  })

  it('trims an explicit secret and does not warn', async () => {
    const e = env({ OPERATOR_SESSION_SECRET: `  ${EXPLICIT}\n` })
    expect(await deriveSessionSecret(e)).toBe(EXPLICIT)
    const health = await healthOf(e)
    expect(health.body.sessionSecretNotice).toBeUndefined()
    expect(health.text).not.toContain(EXPLICIT)
    const session = await sessionOf(e)
    expect(await verifySessionToken(String(session.body.session), EXPLICIT, NOW, e)).toEqual({
      email: OWNER,
      iat: NOW
    })
  })

  it('keeps an explicit secret even when it equals the prompt key', async () => {
    const same = 'same-root-fixture-value'
    const e = env({ OPERATOR_PROMPT_KEY: same, OPERATOR_SESSION_SECRET: same })
    expect(await deriveSessionSecret(e)).toBe(same)
    expect(await deriveSessionSecret({ OPERATOR_PROMPT_KEY: same })).not.toBe(same)
    const health = await healthOf(e)
    expect(health.body.sessionSecretNotice).toBeUndefined()
    expect(health.text).not.toContain(same)
    const session = await sessionOf(e)
    expect(await verifySessionToken(String(session.body.session), same, NOW, e)).toEqual({ email: OWNER, iat: NOW })
  })

  it('does not echo a session secret that is the notice phrase', async () => {
    const e = env({ OPERATOR_SESSION_SECRET: NOTICE })
    expect(await deriveSessionSecret(e)).toBe(NOTICE)
    const health = await healthOf(e)
    expect(health.body.sessionSecretNotice).toBeUndefined()
    expect(health.text).not.toContain(NOTICE)
  })

  it('rejects a prompt-derived cookie once an explicit secret is set', async () => {
    const derivedOnly = await deriveSessionSecret({ OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY })
    const forged = await mintSessionToken(OWNER, NOW, derivedOnly!)
    const res = await handleRequest(
      new Request('https://operator.test/v1/admin/health.json', {
        headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(forged)}` }
      }),
      env({ OPERATOR_SESSION_SECRET: EXPLICIT }),
      {},
      { store: memoryStore(), now: NOW }
    )
    expect(res.status).toBe(401)
    expect(res.headers.get('set-cookie')).toBeNull()
  })
})
