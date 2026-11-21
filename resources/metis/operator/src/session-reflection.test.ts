import { describe, expect, it } from 'vitest'
import { handleRequest, type Env } from './index'
import { memoryStore } from './store'
import { TEST_ADMIN_EMAILS, TEST_INGEST_SECRET, TEST_PROMPT_KEY, TEST_VAULT_KEY, syntheticProviderKey } from './test-fixtures'

const NOW = 1_725_000_000_000

function env(): Env {
  return {
    OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET,
    OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
    ADMIN_EMAILS: TEST_ADMIN_EMAILS,
    OPERATOR_SKILL_PRIVATE_KEY: 'unused',
    OPERATOR_VAULT_KEY: TEST_VAULT_KEY
  }
}

const ownerAccess = { getIdentity: async () => ({ email: 'owner@example.test' }) }

describe('admin session is not reflected to script', () => {
  it('GET /session omits the bearer from the body and from X-Metis-Session, and a cookie-only POST still succeeds', async () => {
    const store = memoryStore()
    const who = await handleRequest(
      new Request('https://operator.test/session', { headers: { accept: 'application/json' } }),
      env(),
      { access: ownerAccess },
      { store, now: NOW }
    )
    expect(who.status).toBe(200)
    expect(who.headers.get('X-Metis-Session')).toBeNull()
    const body = (await who.json()) as { ok?: boolean; session?: unknown }
    expect(body.ok).toBe(true)
    expect(body).not.toHaveProperty('session')
    expect(JSON.stringify(body)).not.toMatch(/v1\|/)

    const setCookie = who.headers.get('set-cookie') || ''
    const pair = setCookie.split(';')[0] || ''
    expect(pair.startsWith('metis_operator_session=')).toBe(true)

    const created = await handleRequest(
      new Request('https://operator.test/v1/admin/keys', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: pair },
        body: JSON.stringify({
          provider: 'anthropic',
          label: 'cookie-only',
          secret: syntheticProviderKey('anthropic', 'c0c0')
        })
      }),
      env(),
      {},
      { store, now: NOW }
    )
    expect(created.status).toBe(200)
    expect(created.headers.get('X-Metis-Session')).toBeNull()
    const written = (await created.json()) as { ok: boolean; last4: string }
    expect(written.ok).toBe(true)
    expect(written.last4).toBe('c0c0')
  })
})
