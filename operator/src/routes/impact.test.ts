import { describe, expect, it } from 'vitest'
import { handleRequest, type Env } from '../index'
import { memoryStore } from '../store'
import { TEST_ADMIN_EMAILS, TEST_INGEST_SECRET, TEST_PROMPT_KEY } from '../test-fixtures'

const NOW = Date.UTC(2026, 8, 15, 14, 0, 0)
const DAY = 24 * 60 * 60 * 1000

function env(): Env {
  return {
    OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET,
    OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
    ADMIN_EMAILS: TEST_ADMIN_EMAILS,
    OPERATOR_SKILL_PRIVATE_KEY: ''
  }
}

const adminAccess = { getIdentity: async () => ({ email: 'owner@example.test' }) }

async function seedStore() {
  const store = memoryStore()
  await store.putGroup({
    id: 'g-1',
    name: 'Commercial',
    tier: 'metis',
    notes: null,
    created_at: NOW - 20 * DAY,
    created_by: 'owner@example.test'
  })
  await store.putGroupMember({
    group_id: 'g-1',
    member: 'rep@example.com',
    kind: 'email',
    added_at: NOW - 20 * DAY,
    added_by: 'owner@example.test'
  })
  await store.upsertSeat({
    device_id: 'dev-rep',
    seat_hash: 'h-rep',
    os: 'darwin',
    app_version: '2.1.0',
    first_seen: NOW - 10 * DAY,
    last_seen: NOW - 1000,
    country: 'FR',
    city: 'Paris',
    region: 'IDF',
    lat: 48.85,
    lon: 2.35,
    last_index_at: null,
    hostname: 'Rep-MacBook',
    sso_email: 'rep@example.com',
    license: 'licensed',
    approval: 'approved',
    license_jti: null
  })
  await store.insertAsk({
    id: 'ask-1',
    device_id: 'dev-rep',
    ts: NOW - 3600_000,
    mode: 'ask',
    skill_id: null,
    skill_version: null,
    provider: 'anthropic',
    model: 'claude-sonnet-4-5-20250929',
    ttft_ms: 350,
    total_ms: 1200,
    input_tokens: 1000,
    output_tokens: 250,
    cache_read: 700,
    cache_write: 100,
    cache_uncached: 200,
    cache_status: 'hit',
    cache_ttl: '1h',
    outcome: 'answered',
    rating: 'up',
    prompt_cipher: 'CIPHER_SHOULD_NEVER_RETURN',
    prompt_iv: 'IV_SHOULD_NEVER_RETURN',
    preview: 'PLAINTEXT_PREVIEW_SHOULD_NEVER_RETURN',
    question_type: 'objection',
    path_tag: 'portal-direct'
  })
  return store
}

describe('GET /v1/admin/impact.json and impact exports', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await handleRequest(
      new Request('https://operator.test/v1/admin/impact.json'),
      env(),
      { access: { getIdentity: async () => null } },
      { store: memoryStore(), now: NOW }
    )
    expect(res.status).toBe(401)
  })

  it('returns change-management metrics with zero prompt content and no-store cache header', async () => {
    const store = await seedStore()
    const res = await handleRequest(
      new Request('https://operator.test/v1/admin/impact.json?days=30&mode=change'),
      env(),
      { access: adminAccess },
      { store, now: NOW }
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = (await res.json()) as {
      ok: boolean
      impact: { privacyMode: string; users: unknown[]; usage: { messagesWindow: number } }
    }
    expect(body.ok).toBe(true)
    expect(body.impact.privacyMode).toBe('change-management')
    expect(body.impact.users).toHaveLength(1)
    expect(body.impact.usage.messagesWindow).toBe(1)
    const raw = JSON.stringify(body)
    expect(raw).not.toContain('CIPHER_SHOULD_NEVER_RETURN')
    expect(raw).not.toContain('PLAINTEXT_PREVIEW_SHOULD_NEVER_RETURN')
  })

  it('strips all individual PII when ?mode=excom is requested', async () => {
    const store = await seedStore()
    const res = await handleRequest(
      new Request('https://operator.test/v1/admin/impact.json?days=7&mode=excom'),
      env(),
      { access: adminAccess },
      { store, now: NOW }
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      ok: boolean
      impact: { windowDays: number; privacyMode: string; users: unknown[]; groups: unknown[] }
    }
    expect(body.ok).toBe(true)
    expect(body.impact.windowDays).toBe(7)
    expect(body.impact.privacyMode).toBe('excom-aggregated')
    expect(body.impact.users).toEqual([])
    expect(body.impact.groups.length).toBe(1)
    const raw = JSON.stringify(body)
    expect(raw).not.toContain('rep@example.com')
    expect(raw).not.toContain('Rep-MacBook')
    expect(raw).not.toContain('dev-rep')
  })

  it('exports impact_groups (ExCom-safe) and impact_users (zero content) via CSV and XLSX', async () => {
    const store = await seedStore()
    const csvGroups = await handleRequest(
      new Request('https://operator.test/v1/admin/export.csv?table=impact_groups&days=30'),
      env(),
      { access: adminAccess },
      { store, now: NOW }
    )
    expect(csvGroups.status).toBe(200)
    const groupsText = await csvGroups.text()
    expect(groupsText).toContain('Commercial')
    expect(groupsText).not.toContain('rep@example.com')
    expect(groupsText).not.toContain('PLAINTEXT_PREVIEW')

    const xlsxGroups = await handleRequest(
      new Request('https://operator.test/v1/admin/export.xlsx?table=impact_groups&days=30'),
      env(),
      { access: adminAccess },
      { store, now: NOW }
    )
    expect(xlsxGroups.status).toBe(200)
    expect(xlsxGroups.headers.get('content-type')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    )

    const csvUsers = await handleRequest(
      new Request('https://operator.test/v1/admin/export.csv?table=impact_users&days=30'),
      env(),
      { access: adminAccess },
      { store, now: NOW }
    )
    expect(csvUsers.status).toBe(200)
    const usersText = await csvUsers.text()
    expect(usersText).toContain('rep@example.com')
    expect(usersText).not.toContain('PLAINTEXT_PREVIEW')
  })

  it('E8: POST /v1/admin/impact/reclaim-dormant supports dryRun preview and actual revocation with audit', async () => {
    const store = await seedStore()
    // Add a dormant licensed seat (installed 30d ago, no asks ever, approved)
    await store.upsertSeat({
      device_id: 'dev-dormant-1',
      seat_hash: 'h-dorm',
      os: 'win32',
      app_version: '2.1.0',
      first_seen: NOW - 30 * DAY,
      last_seen: NOW - 20 * DAY,
      country: 'FR',
      city: 'Lyon',
      region: 'ARA',
      lat: 45.76,
      lon: 4.83,
      last_index_at: null,
      hostname: 'Dormant-PC',
      sso_email: 'dormant@example.com',
      license: 'licensed',
      approval: 'approved',
      license_jti: null
    })

    // 1. Dry-run lists exact dormant seat without mutating
    const dryRes = await handleRequest(
      new Request('https://operator.test/v1/admin/impact/reclaim-dormant', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dryRun: true, thresholdDays: 14 })
      }),
      env(),
      { access: adminAccess },
      { store, now: NOW }
    )
    expect(dryRes.status).toBe(200)
    const dryBody = (await dryRes.json()) as {
      ok: boolean
      dryRun: boolean
      count: number
      seats: { deviceId: string }[]
    }
    expect(dryBody.ok).toBe(true)
    expect(dryBody.dryRun).toBe(true)
    expect(dryBody.count).toBe(1)
    expect(dryBody.seats[0].deviceId).toBe('dev-dormant-1')
    expect((await store.getSeat('dev-dormant-1'))?.approval).toBe('approved')

    // 2. Actual reclaim revokes seat and writes audit row
    const realRes = await handleRequest(
      new Request('https://operator.test/v1/admin/impact/reclaim-dormant', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dryRun: false, thresholdDays: 14 })
      }),
      env(),
      { access: adminAccess },
      { store, now: NOW }
    )
    expect(realRes.status).toBe(200)
    const realBody = (await realRes.json()) as { ok: boolean; dryRun: boolean; reclaimedCount: number }
    expect(realBody.ok).toBe(true)
    expect(realBody.dryRun).toBe(false)
    expect(realBody.reclaimedCount).toBe(1)
    expect((await store.getSeat('dev-dormant-1'))?.approval).toBe('revoked')
    const audits = await store.listAudit(10, { action: 'impact-reclaim-dormant' })
    expect(audits).toHaveLength(1)
  })
})
