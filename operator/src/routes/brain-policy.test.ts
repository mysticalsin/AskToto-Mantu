import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { handleRequest, type Env } from '../index'
import { hmacHex } from '../hmac'
import { sha256Hex } from '../crypto'
import type { D1DatabaseLike } from '../d1'
import { memoryStore, type OperatorStore } from '../store'
import {
  TEST_INGEST_SECRET,
  TEST_PROMPT_KEY,
  TEST_ADMIN_EMAILS,
  TEST_ADMIN_EMAIL,
  TEST_OWNER_EMAIL
} from '../test-fixtures'
import { ingestCanonical, OPERATOR_HMAC_HEADERS } from '../../../src/shared/operator-hmac'
import {
  DEFAULT_BRAIN_POLICY_BODY,
  canonicalUnmanagedBrainPolicyPayload,
  verifyBrainPolicyPayload,
  canonicalBrainPolicyPayload,
  type BrainPolicyDocument
} from '../../../src/shared/brain-policy'
import { BRAIN_POLICY_MIGRATIONS } from '../brain-policy'

const NOW = 1_725_000_000_000

function sqliteD1(db: DatabaseSync): D1DatabaseLike {
  return {
    prepare(sql: string) {
      const stmt = db.prepare(sql)
      let bound: unknown[] = []
      const wrapper = {
        bind(...values: unknown[]) {
          bound = values
          return wrapper
        },
        async first<T>() {
          return ((stmt.get(...(bound as never[])) as T) ?? null) as T | null
        },
        async all<T>() {
          return { results: stmt.all(...(bound as never[])) as T[] }
        },
        async run() {
          return stmt.run(...(bound as never[]))
        }
      }
      return wrapper
    }
  }
}

const freshDb = (): DatabaseSync => {
  const db = new DatabaseSync(':memory:')
  for (const stmt of BRAIN_POLICY_MIGRATIONS) db.exec(stmt)
  return db
}

const env = (overrides: Partial<Env> = {}): Env => ({
  OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET,
  OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
  ADMIN_EMAILS: TEST_ADMIN_EMAILS,
  OWNER_EMAILS: TEST_OWNER_EMAIL,
  OPERATOR_SKILL_PRIVATE_KEY: '',
  ...overrides
})

const ownerAccess = { getIdentity: async () => ({ email: TEST_OWNER_EMAIL }) }
const adminAccess = { getIdentity: async () => ({ email: TEST_ADMIN_EMAIL }) }
const nobody = { getIdentity: async () => null }

const put = (db: D1DatabaseLike, body: unknown, access: unknown, store: OperatorStore = memoryStore(), at = NOW) =>
  handleRequest(
    new Request('https://operator.test/v1/admin/brain-policy.json', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    }),
    { ...env(), DB: db },
    { access } as never,
    { store, now: at }
  )

async function signed(
  path: string,
  method: string,
  body: string,
  secret = TEST_INGEST_SECRET,
  device = 'd'.repeat(32)
) {
  const ts = String(NOW)
  const nonce = randomUUID()
  const sig = await hmacHex(secret, ingestCanonical(ts, nonce, device, await sha256Hex(body)))
  return new Request(`https://operator.test${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      [OPERATOR_HMAC_HEADERS.ts]: ts,
      [OPERATOR_HMAC_HEADERS.nonce]: nonce,
      [OPERATOR_HMAC_HEADERS.device]: device,
      [OPERATOR_HMAC_HEADERS.sig]: sig
    },
    ...(method === 'GET' ? {} : { body })
  })
}

describe('admin brain policy routes', () => {
  it('requires admin sign-in for read, write and the report', async () => {
    for (const [method, path] of [
      ['GET', '/v1/admin/brain-policy.json'],
      ['PUT', '/v1/admin/brain-policy.json'],
      ['GET', '/v1/admin/brain-privacy.json']
    ] as const) {
      const res = await handleRequest(
        new Request(`https://operator.test${path}`, { method, ...(method === 'PUT' ? { body: '{}' } : {}) }),
        env(),
        { access: nobody } as never,
        { store: memoryStore(), now: NOW }
      )
      expect(res.status).toBe(401)
    }
  })

  it('GET reports null policy and the caller owner state', async () => {
    const get = (access: unknown) =>
      handleRequest(
        new Request('https://operator.test/v1/admin/brain-policy.json'),
        { ...env(), DB: sqliteD1(freshDb()) },
        { access } as never,
        { store: memoryStore(), now: NOW }
      )
    expect(await (await get(ownerAccess)).json()).toMatchObject({ ok: true, policy: null, isOwner: true })
    expect(await (await get(adminAccess)).json()).toMatchObject({ isOwner: false })
  })

  it('a non-owner admin is refused with 403 and an audit event, writing nothing', async () => {
    const db = sqliteD1(freshDb())
    const store = memoryStore()
    const res = await put(db, DEFAULT_BRAIN_POLICY_BODY, adminAccess, store)
    expect(res.status).toBe(403)
    expect(await store.listAudit(10, { action: 'brain-policy.denied' })).toHaveLength(1)
    expect(await store.listAudit(10, { action: 'brain-policy.update' })).toHaveLength(0)
    const get = await handleRequest(
      new Request('https://operator.test/v1/admin/brain-policy.json'),
      { ...env(), DB: db },
      { access: ownerAccess } as never,
      { store, now: NOW }
    )
    expect(((await get.json()) as { policy: unknown }).policy).toBeNull()
  })

  it('the owner saves, it is audited with before/after, and a tightening save follows a tightening save', async () => {
    const db = sqliteD1(freshDb())
    const store = memoryStore()
    expect((await put(db, { ...DEFAULT_BRAIN_POLICY_BODY, brainRetentionMonths: 12 }, ownerAccess, store)).status).toBe(
      200
    )
    expect(
      (
        await put(
          db,
          { ...DEFAULT_BRAIN_POLICY_BODY, brainRetentionMonths: 6, coaching: false },
          ownerAccess,
          store,
          NOW + 5
        )
      ).status
    ).toBe(200)
    const rows = await store.listAudit(10, { action: 'brain-policy.update' })
    expect(rows).toHaveLength(2)
    expect(rows[0]?.detail).toContain('brainRetentionMonths')
  })

  it('refuses to loosen: retention above its cap and a confidential override are 400 naming the field', async () => {
    const db = sqliteD1(freshDb())
    for (const [bad, field] of [
      [{ ...DEFAULT_BRAIN_POLICY_BODY, brainRetentionMonths: 36 }, 'brainRetentionMonths'],
      [{ ...DEFAULT_BRAIN_POLICY_BODY, recruitingRetentionMonths: 18 }, 'recruitingRetentionMonths'],
      [{ ...DEFAULT_BRAIN_POLICY_BODY, confidential: 'include' }, 'confidential']
    ] as const) {
      const res = await put(db, bad, ownerAccess)
      expect(res.status).toBe(400)
      expect(((await res.json()) as { error: string }).error).toContain(field)
    }
  })

  it('serves the content-free filter report to admins', async () => {
    const store = memoryStore()
    await store.insertEvent({
      id: 'b1',
      ts: NOW - 10,
      kind: 'brain_filter',
      actor: null,
      device_id: 'd',
      country: null,
      detail: 's:confidential'
    })
    const res = await handleRequest(
      new Request('https://operator.test/v1/admin/brain-privacy.json'),
      env(),
      { access: adminAccess } as never,
      { store, now: NOW }
    )
    const body = (await res.json()) as { report: { skipped: number; skippedByReason: Record<string, number> } }
    expect(body.report.skipped).toBe(1)
    expect(body.report.skippedByReason.confidential).toBe(1)
  })
})

describe('GET /v1/brain-policy (device)', () => {
  it('signs "not managed" so a forged null cannot be mistaken for it', async () => {
    const res = await handleRequest(
      await signed('/v1/brain-policy', 'GET', ''),
      { ...env(), DB: sqliteD1(freshDb()) },
      {},
      { store: memoryStore(), now: NOW }
    )
    const body = (await res.json()) as { policy: unknown; issuedAt: number; signature: string }
    expect(body.policy).toBeNull()
    expect(
      await verifyBrainPolicyPayload(
        TEST_INGEST_SECRET,
        canonicalUnmanagedBrainPolicyPayload(body.issuedAt),
        body.signature
      )
    ).toBe(true)
  })

  it('returns the saved policy signed with the secret the request proved', async () => {
    const db = sqliteD1(freshDb())
    await put(db, { ...DEFAULT_BRAIN_POLICY_BODY, employment: 'exclude' }, ownerAccess)
    const res = await handleRequest(
      await signed('/v1/brain-policy', 'GET', ''),
      { ...env(), DB: db },
      {},
      { store: memoryStore(), now: NOW }
    )
    const body = (await res.json()) as { policy: BrainPolicyDocument; signature: string }
    expect(body.policy.employment).toBe('exclude')
    expect(
      await verifyBrainPolicyPayload(TEST_INGEST_SECRET, canonicalBrainPolicyPayload(body.policy), body.signature)
    ).toBe(true)
    expect(
      await verifyBrainPolicyPayload(
        TEST_INGEST_SECRET,
        canonicalBrainPolicyPayload({ ...body.policy, employment: 'recruiting' }),
        body.signature
      )
    ).toBe(false)
  })

  it('rejects unsigned and wrongly signed requests, and non-GET methods', async () => {
    const e = { ...env(), DB: sqliteD1(freshDb()) }
    expect(
      (
        await handleRequest(
          new Request('https://operator.test/v1/brain-policy'),
          e,
          {},
          { store: memoryStore(), now: NOW }
        )
      ).status
    ).toBe(401)
    expect(
      (
        await handleRequest(
          await signed('/v1/brain-policy', 'GET', '', 'wrong'),
          e,
          {},
          { store: memoryStore(), now: NOW }
        )
      ).status
    ).toBe(401)
    expect(
      (await handleRequest(await signed('/v1/brain-policy', 'POST', '{}'), e, {}, { store: memoryStore(), now: NOW }))
        .status
    ).toBe(405)
  })
})

describe('brain_filter ingest', () => {
  const post = (store: OperatorStore, payload: Record<string, unknown>) =>
    signed('/v1/ingest', 'POST', JSON.stringify(payload)).then((r) => handleRequest(r, env(), {}, { store, now: NOW }))

  it('stores only the closed count vocabulary and drops anything else the device sends', async () => {
    const store = memoryStore()
    const res = await post(store, {
      event: 'brain_filter',
      id: 'bf-1',
      ts: NOW,
      detail: 'f:special=2,personal=1,protected=0,contact=3,evidence=1,outofscope=0,kept=9,dropped=4',
      transcript: 'Alice Example said her diagnosis is private',
      quote: 'a verbatim quote',
      meeting: 'acme-call.md'
    })
    expect(res.status).toBe(200)
    const events = (await store.listEvents(10)).filter((e) => e.kind === 'brain_filter')
    expect(events).toHaveLength(1)
    expect(events[0]?.detail).toBe(
      'f:special=2,personal=1,protected=0,contact=3,evidence=1,outofscope=0,kept=9,dropped=4'
    )
    expect(JSON.stringify(events)).not.toMatch(/alice|diagnosis|verbatim|acme/i)
  })

  it('ignores a malformed or free-text detail and dedupes a replay', async () => {
    const store = memoryStore()
    await post(store, {
      event: 'brain_filter',
      id: 'bf-2',
      ts: NOW,
      detail: 'Alice Example was rejected because of age'
    })
    await post(store, { event: 'brain_filter', id: 'bf-3', ts: NOW, detail: 's:employment_excluded' })
    await post(store, { event: 'brain_filter', id: 'bf-3', ts: NOW, detail: 's:employment_excluded' })
    const events = (await store.listEvents(10)).filter((e) => e.kind === 'brain_filter')
    expect(events.map((e) => e.detail)).toEqual(['s:employment_excluded'])
  })
})
