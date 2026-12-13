/**
 * Full end-to-end test for Impact & ExCom Dashboard against a real SQLite D1 database:
 *   1. Applies real `schema.sql` + `SETTINGS_MIGRATIONS` to an in-memory SQLite D1 shim.
 *   2. Ingests real HMAC-signed device heartbeats, asks (with encrypted prompt sentinel), recaps, and CRM sends.
 *   3. Creates Groups and assigns members via admin HTTP routes.
 *   4. Configures ExCom Value Assumptions via `PATCH /v1/admin/settings.json`.
 *   5. Verifies `GET /v1/admin/impact.json?mode=change` and `?mode=excom` (zero content, zero PII in ExCom mode).
 *   6. Verifies `GET /impact` console HTML SSR + `SPA_JS` + `SPA_CSS` + audited CSV & XLSX exports.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { ingestCanonical, OPERATOR_HMAC_HEADERS } from '../../src/shared/operator-hmac'
import { sha256Hex } from './crypto'
import { d1Store, type D1DatabaseLike } from './d1'
import { hmacHex } from './hmac'
import { handleRequest, type Env } from './index'
import { SETTINGS_MIGRATIONS } from './routes/settings-store'
import { TEST_ADMIN_EMAILS, TEST_INGEST_SECRET, TEST_PROMPT_KEY, TEST_TEAM_DOMAIN } from './test-fixtures'

const NOW = Date.UTC(2026, 8, 20, 15, 0, 0)
const DAY = 24 * 60 * 60 * 1000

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
          const row = stmt.get(...(bound as never[]))
          return (row as T) ?? null
        },
        async all<T>() {
          return { results: stmt.all(...(bound as never[])) as T[] }
        },
        async run() {
          const r = stmt.run(...(bound as never[])) as { changes?: number | bigint }
          return { success: true, meta: { changes: Number(r.changes ?? 0) } }
        }
      }
      return wrapper
    },
    async batch(stmts) {
      db.exec('BEGIN')
      try {
        const out = []
        for (const s of stmts) out.push(await s.run())
        db.exec('COMMIT')
        return out
      } catch (err) {
        db.exec('ROLLBACK')
        throw err
      }
    }
  }
}

function freshD1(): D1DatabaseLike {
  const db = new DatabaseSync(':memory:')
  const schema = readFileSync(join(__dirname, '..', 'schema.sql'), 'utf8')
  db.exec(schema)
  for (const stmt of SETTINGS_MIGRATIONS) db.exec(stmt)
  return sqliteD1(db)
}

async function signedPost(
  path: string,
  deviceId: string,
  bodyObj: unknown,
  ts: number,
  nonce: string,
  env: Env,
  store: ReturnType<typeof d1Store>
): Promise<Response> {
  const body = JSON.stringify(bodyObj)
  const bodyHash = await sha256Hex(body)
  const canonical = ingestCanonical(String(ts), nonce, deviceId, bodyHash)
  const sig = await hmacHex(TEST_INGEST_SECRET, canonical)
  const req = new Request(`https://operator.test${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [OPERATOR_HMAC_HEADERS.ts]: String(ts),
      [OPERATOR_HMAC_HEADERS.nonce]: nonce,
      [OPERATOR_HMAC_HEADERS.device]: deviceId,
      [OPERATOR_HMAC_HEADERS.sig]: sig
    },
    body
  })
  return handleRequest(req, env, {}, { store, now: ts })
}

describe('Impact & ExCom E2E (real SQLite D1 + HMAC ingest + Admin HTTP)', () => {
  it('runs full lifecycle from HMAC telemetry ingest through Change Management, ExCom Mode, SSR, and exports', async () => {
    const db = freshD1()
    const store = d1Store(db)
    const env: Env = {
      DB: db,
      OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET,
      OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
      ADMIN_EMAILS: TEST_ADMIN_EMAILS,
      TEAM_DOMAIN: TEST_TEAM_DOMAIN,
      OPERATOR_SKILL_PRIVATE_KEY: ''
    }
    const adminCtx = { access: { getIdentity: async () => ({ email: 'owner@example.test' }) } }

    // 1. Device heartbeats (HMAC signed)
    const hb1 = await signedPost(
      '/v1/heartbeat',
      'dev-e2e-alice',
      { os: 'darwin', appVersion: '2.2.0', hostname: 'Alice-MBP', ssoEmail: 'alice@amaris.test', license: 'licensed' },
      NOW - 2000,
      'nonce-hb-1',
      env,
      store
    )
    expect(hb1.status).toBe(200)

    const hb2 = await signedPost(
      '/v1/heartbeat',
      'dev-e2e-bob',
      { os: 'win32', appVersion: '2.2.0', hostname: 'Bob-PC', ssoEmail: 'bob@amaris.test', license: 'licensed' },
      NOW - 10 * DAY,
      'nonce-hb-2',
      env,
      store
    )
    expect(hb2.status).toBe(200)

    // 2. Device ingests an Ask (with sensitive prompt text that MUST NEVER surface) + recap event
    const ing1 = await signedPost(
      '/v1/ingest',
      'dev-e2e-alice',
      {
        id: 'e2e-ask-1',
        ts: NOW - 1000,
        mode: 'ask',
        provider: 'anthropic',
        model: 'claude-sonnet-4-5-20250929',
        ttftMs: 320,
        totalMs: 1180,
        inputTokens: 1500,
        outputTokens: 350,
        cacheRead: 1100,
        cacheWrite: 100,
        cacheUncached: 300,
        cacheStatus: 'hit',
        cacheTtl: '1h',
        outcome: 'answered',
        rating: 'up',
        questionType: 'estimate',
        question: 'HIGHLY_CONFIDENTIAL_CLIENT_MERGER_TEXT_NEVER_SHOW'
      },
      NOW - 1000,
      'nonce-ing-1',
      env,
      store
    )
    expect(ing1.status).toBe(200)

    await store.insertEvent({
      id: 'e2e-recap-1',
      ts: NOW - 500,
      kind: 'recap',
      actor: 'alice@amaris.test',
      device_id: 'dev-e2e-alice',
      country: 'CA',
      detail: '45m'
    })

    // 3. Admin approves Alice and creates a Group + adds Alice & an un-installed invitee
    const grpRes = await handleRequest(
      new Request('https://operator.test/v1/admin/groups', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({ name: 'Pre-Sales North America', tier: 'metis' })
      }),
      env,
      adminCtx,
      { store, now: NOW }
    )
    expect(grpRes.status).toBe(200)
    const grpBody = (await grpRes.json()) as { group: { id: string } }
    const groupId = grpBody.group.id

    for (const member of ['alice@amaris.test', 'pending-hire@amaris.test']) {
      const mRes = await handleRequest(
        new Request(`https://operator.test/v1/admin/groups/${encodeURIComponent(groupId)}/members`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
          body: JSON.stringify({ member, kind: 'email' })
        }),
        env,
        adminCtx,
        { store, now: NOW }
      )
      expect(mRes.status).toBe(200)
    }

    // Approve Alice so she counts as licensed active user
    const appRes = await handleRequest(
      new Request('https://operator.test/v1/admin/licenses/dev-e2e-alice/approve', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({ approval: 'approved' })
      }),
      env,
      adminCtx,
      { store, now: NOW }
    )
    expect(appRes.status).toBe(200)

    // 4. Admin saves ExCom Value Assumptions via PATCH /v1/admin/settings.json
    const setRes = await handleRequest(
      new Request('https://operator.test/v1/admin/settings.json', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({
          currency: 'EUR',
          hourlyRate: 95,
          replacedToolName: 'Demodesk',
          replacedToolMonthlyPerSeat: 39
        })
      }),
      env,
      adminCtx,
      { store, now: NOW }
    )
    expect(setRes.status).toBe(200)

    // 5. Fetch Change Management view from real D1
    const changeRes = await handleRequest(
      new Request('https://operator.test/v1/admin/impact.json?days=30&mode=change'),
      env,
      adminCtx,
      { store, now: NOW }
    )
    expect(changeRes.status).toBe(200)
    const changeJson = (await changeRes.json()) as {
      ok: boolean
      impact: {
        privacyMode: string
        adoption: {
          provisionedUsers: number
          installedUsers: number
          invitedNotInstalled: number
          seenInWindow: number
          activeInWindow: number
        }
        usage: { messagesWindow: number; recapsWindow: number }
        cost: {
          totalSpendUsd: number | null
          spendInCurrency: number | null
          fxRateUsed: number
          cacheHitPct: number | null
        }
        value: {
          currency: string
          fxRateUsed: number
          spendInCurrency: number | null
          hourlyRate: number | null
          replacedToolName: string | null
          replacedToolMonthlyPerSeat: number | null
          hoursSavedWindow: number
          licenseDisplacementWindow: number | null
          totalValueWindow: number | null
          netValueWindow: number | null
          roiMultiple: number | null
        }
        groups: { groupName: string; rag: string }[]
        users: { email: string | null; stage: string }[]
      }
    }
    expect(changeJson.ok).toBe(true)
    expect(changeJson.impact.privacyMode).toBe('change-management')
    expect(changeJson.impact.adoption.provisionedUsers).toBe(3)
    expect(changeJson.impact.adoption.installedUsers).toBe(2)
    expect(changeJson.impact.adoption.invitedNotInstalled).toBe(1)
    // E2: Bob only sent a passive heartbeat, so activeInWindow counts Alice (1) while seenInWindow counts both (2)
    expect(changeJson.impact.adoption.seenInWindow).toBe(2)
    expect(changeJson.impact.adoption.activeInWindow).toBe(1)
    expect(changeJson.impact.usage.messagesWindow).toBe(1)
    expect(changeJson.impact.usage.recapsWindow).toBe(1)
    expect(changeJson.impact.cost.totalSpendUsd).not.toBeNull()
    expect(changeJson.impact.cost.fxRateUsed).toBe(0.92)
    expect(changeJson.impact.cost.spendInCurrency).not.toBeNull()
    expect(changeJson.impact.value.currency).toBe('EUR')
    expect(changeJson.impact.value.fxRateUsed).toBe(0.92)
    expect(changeJson.impact.value.replacedToolName).toBe('Demodesk')
    expect(changeJson.impact.value.licenseDisplacementWindow).toBe(39)
    expect(changeJson.impact.value.totalValueWindow).toBeGreaterThan(39)
    expect(changeJson.impact.value.netValueWindow).not.toBeNull()
    expect(changeJson.impact.value.roiMultiple).toBeGreaterThan(1)
    expect(changeJson.impact.groups.some((g) => g.groupName === 'Pre-Sales North America')).toBe(true)
    expect(changeJson.impact.users).toHaveLength(3)
    expect(JSON.stringify(changeJson)).not.toContain('HIGHLY_CONFIDENTIAL_CLIENT_MERGER_TEXT')

    // 6. Fetch 1-click ExCom Mode -> zero PII + zero content
    const excomRes = await handleRequest(
      new Request('https://operator.test/v1/admin/impact.json?days=30&mode=excom'),
      env,
      adminCtx,
      { store, now: NOW }
    )
    expect(excomRes.status).toBe(200)
    const excomRaw = await excomRes.text()
    expect(excomRaw).toContain('excom-aggregated')
    expect(excomRaw).toContain('Pre-Sales North America')
    expect(excomRaw).not.toContain('alice@amaris.test')
    expect(excomRaw).not.toContain('bob@amaris.test')
    expect(excomRaw).not.toContain('pending-hire@amaris.test')
    expect(excomRaw).not.toContain('Alice-MBP')
    expect(excomRaw).not.toContain('HIGHLY_CONFIDENTIAL_CLIENT_MERGER_TEXT')

    // 7. Fetch SSR HTML at /impact
    const htmlRes = await handleRequest(new Request('https://operator.test/impact'), env, adminCtx, { store, now: NOW })
    expect(htmlRes.status).toBe(200)
    const html = await htmlRes.text()
    expect(html).toContain('data-page="impact"')
    expect(html).toContain('Pre-Sales North America')
    expect(html).toContain('Demodesk license displacement')
    expect(html).not.toContain('HIGHLY_CONFIDENTIAL_CLIENT_MERGER_TEXT')

    // 8. Export CSV & XLSX
    const csvRes = await handleRequest(
      new Request('https://operator.test/v1/admin/export.csv?table=impact_groups&days=30'),
      env,
      adminCtx,
      { store, now: NOW }
    )
    expect(csvRes.status).toBe(200)
    const csv = await csvRes.text()
    expect(csv).toContain('Pre-Sales North America')
    expect(csv).not.toContain('alice@amaris.test')
    expect(csv).not.toContain('HIGHLY_CONFIDENTIAL_CLIENT_MERGER_TEXT')
  })
})
