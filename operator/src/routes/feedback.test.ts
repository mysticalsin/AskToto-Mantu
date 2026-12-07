import { describe, expect, it } from 'vitest'
import { memoryStore } from '../store'
import { migratedDb, sqliteD1 } from '../test-d1'
import {
  TEST_ADMIN_EMAIL,
  TEST_ADMIN_EMAILS,
  TEST_OWNER_EMAIL,
  TEST_PROMPT_KEY,
  TEST_TEAM_DOMAIN
} from '../test-fixtures'
import { handleRequest, type Env } from '../index'
import { insertFeedback, REPORT_RETAIN_MS, SCREENSHOT_RETAIN_MS, DIAGNOSTICS_OPEN_MS } from '../feedback/store'

const NOW = 1_800_000_000_000
const ID = '11111111-1111-4111-8111-000000000021'
const OTHER = '11111111-1111-4111-8111-000000000022'
const LOG = 'boot-sequence-line'
const SHOT = 'AAAA'

function env(db: ReturnType<typeof sqliteD1>): Env {
  return {
    OPERATOR_INGEST_SECRET: 'operator-ingest-secret-for-tests',
    OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
    ADMIN_EMAILS: TEST_ADMIN_EMAILS,
    OWNER_EMAILS: TEST_OWNER_EMAIL,
    TEAM_DOMAIN: TEST_TEAM_DOMAIN,
    OPERATOR_SKILL_PRIVATE_KEY: '',
    DB: db
  }
}

const as = (email: string) => ({ getIdentity: async () => ({ email }) })

function call(path: string, email: string, db: ReturnType<typeof sqliteD1>, method = 'GET', body?: unknown) {
  return handleRequest(
    new Request(`https://operator.test${path}`, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined
    }),
    env(db),
    { access: as(email) },
    { store: memoryStore(), now: NOW }
  )
}

async function seed(db: ReturnType<typeof sqliteD1>): Promise<void> {
  await insertFeedback(db, {
    id: ID,
    deviceId: 'device-feedback-0001',
    licenseJti: 'jti-not-for-the-console',
    receivedAt: NOW - 3_600_000,
    kind: 'crash',
    text: 'The overlay froze after a click.',
    appVersion: '2.20.0',
    platform: 'darwin',
    arch: 'arm64',
    osVersion: '15.0',
    crashJson: JSON.stringify({ prevShutdown: 'unclean', earlyDeath: false, consecutive: 1, crashLogs: 1, dumps: [] }),
    purgeAfter: NOW + REPORT_RETAIN_MS,
    diagnostics: {
      body: JSON.stringify({ files: [{ name: 'app.log', sha256: 'ab'.repeat(32), redactions: 0, text: LOG }] }),
      bytes: 80,
      purgeAfter: NOW + DIAGNOSTICS_OPEN_MS
    },
    screenshot: { body: SHOT, bytes: 3, purgeAfter: NOW + SCREENSHOT_RETAIN_MS }
  })
  await insertFeedback(db, {
    id: OTHER,
    deviceId: 'device-feedback-0002',
    licenseJti: null,
    receivedAt: NOW,
    kind: 'feature',
    text: 'A second report.',
    appVersion: '2.20.0',
    platform: 'win32',
    arch: 'x64',
    osVersion: '10.0',
    crashJson: null,
    purgeAfter: NOW + REPORT_RETAIN_MS,
    diagnostics: null,
    screenshot: null
  })
}

describe('owner feedback inbox', () => {
  const paths = [
    `/v1/admin/feedback.json`,
    `/v1/admin/feedback/${ID}.json`,
    `/v1/admin/feedback/${ID}/screenshot`,
    `/v1/admin/feedback/${ID}/decision`
  ]

  it('gives a non-owner 403 on every feedback route', async () => {
    const db = sqliteD1(migratedDb())
    await seed(db)
    for (const path of paths) {
      const method = path.endsWith('/decision') ? 'POST' : 'GET'
      const res = await call(path, TEST_ADMIN_EMAIL, db, method, method === 'POST' ? { action: 'reject' } : undefined)
      expect(res.status, path).toBe(403)
      expect(await res.json()).toMatchObject({ code: 'not-owner' })
    }
  })

  it('lists without blobs and returns diagnostics and the screenshot to the owner', async () => {
    const db = sqliteD1(migratedDb())
    const store = memoryStore()
    await seed(db)
    const listRes = await handleRequest(new Request('https://operator.test/v1/admin/feedback.json'), env(db), {
      access: as(TEST_OWNER_EMAIL)
    }, { store, now: NOW })
    expect(listRes.status).toBe(200)
    const list = (await listRes.json()) as { ok: boolean; newCount: number; reports: Array<Record<string, unknown>> }
    expect(list.newCount).toBe(2)
    expect(list.reports.map((r) => r.id)).toEqual([OTHER, ID])
    const packed = JSON.stringify(list)
    expect(packed).not.toContain(SHOT)
    expect(packed).not.toContain(LOG)
    expect(packed).not.toContain('device-feedback')
    expect(packed).not.toContain('jti-not-for-the-console')
    expect(list.reports[1]).toMatchObject({ kind: 'crash', appVersion: '2.20.0', platform: 'darwin', status: 'new' })
    expect(list.reports[0]).not.toHaveProperty('text')

    const detailRes = await call(`/v1/admin/feedback/${ID}.json`, TEST_OWNER_EMAIL, db)
    const detail = (await detailRes.json()) as { report: Record<string, unknown> }
    expect(detail.report.text).toContain('overlay froze')
    expect(JSON.stringify(detail.report.diagnostics)).toContain(LOG)
    expect(JSON.stringify(detail.report.crash)).toContain('unclean')
    expect(detail.report.hasScreenshot).toBe(true)
    expect(JSON.stringify(detail)).not.toContain(SHOT)
    expect(JSON.stringify(detail)).not.toContain('device-feedback')

    const shot = await call(`/v1/admin/feedback/${ID}/screenshot`, TEST_OWNER_EMAIL, db)
    expect(shot.status).toBe(200)
    expect(shot.headers.get('content-type')).toContain('image/jpeg')
    expect(shot.headers.get('cache-control')).toContain('no-store')
    const bytes = new Uint8Array(await shot.arrayBuffer())
    expect(Array.from(bytes)).toEqual([0, 0, 0])
  })

  it('validates and rejects with id-only audits, and a second decision is a no-op', async () => {
    const db = sqliteD1(migratedDb())
    const store = memoryStore()
    await seed(db)
    const deny = await handleRequest(
      new Request(`https://operator.test/v1/admin/feedback/${ID}/decision`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'validate' })
      }),
      env(db),
      { access: as(TEST_OWNER_EMAIL) },
      { store, now: NOW }
    )
    expect(deny.status).toBe(400)
    const ok = await handleRequest(
      new Request(`https://operator.test/v1/admin/feedback/${ID}/decision`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'validate', severity: 2, title: 'Overlay freeze', note: 'seen once' })
      }),
      env(db),
      { access: as(TEST_OWNER_EMAIL) },
      { store, now: NOW }
    )
    expect(ok.status).toBe(200)
    expect(await ok.json()).toMatchObject({ ok: true, status: 'validated', severity: 2 })
    const again = await handleRequest(
      new Request(`https://operator.test/v1/admin/feedback/${ID}/decision`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'reject', note: 'changed my mind' })
      }),
      env(db),
      { access: as(TEST_OWNER_EMAIL) },
      { store, now: NOW + 1 }
    )
    expect(again.status).toBe(200)
    expect(await again.json()).toMatchObject({ status: 'validated', severity: 2 })
    const rejected = await handleRequest(
      new Request(`https://operator.test/v1/admin/feedback/${OTHER}/decision`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'reject', note: 'not a bug' })
      }),
      env(db),
      { access: as(TEST_OWNER_EMAIL) },
      { store, now: NOW }
    )
    expect(rejected.status).toBe(200)
    expect(await rejected.json()).toMatchObject({ status: 'rejected' })
    const audits = await store.listAudit(20)
    const validate = audits.find((a) => a.action === 'feedback.validate')
    const reject = audits.find((a) => a.action === 'feedback.reject')
    expect(validate?.ask_id).toBe(ID)
    expect(validate?.detail).toBe(ID)
    expect(reject?.ask_id).toBe(OTHER)
    expect(reject?.detail).toBe(OTHER)
    const packed = JSON.stringify(audits)
    expect(packed).not.toContain('overlay froze')
    expect(packed).not.toContain('not a bug')
    expect(packed).not.toContain('seen once')
    expect(audits.filter((a) => a.action === 'feedback.validate')).toHaveLength(1)
    const ticket = await call(`/v1/admin/feedback/${ID}/ticket`, TEST_OWNER_EMAIL, db, 'POST', { title: 'x' })
    expect(ticket.status).toBe(400)
    expect(await ticket.json()).toEqual({ ok: false, error: 'invalid ticket' })
  })
})
