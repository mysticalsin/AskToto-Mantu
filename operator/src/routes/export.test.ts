import { describe, expect, it } from 'vitest'
import { handleRequest, type Env } from '../index'
import { memoryStore } from '../store'
import { TEST_INGEST_SECRET, TEST_PROMPT_KEY, TEST_ADMIN_EMAILS } from '../test-fixtures'

const NOW = 1_725_000_000_000

function env(): Env {
  return {
    OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET,
    OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
    ADMIN_EMAILS: TEST_ADMIN_EMAILS,
    OPERATOR_SKILL_PRIVATE_KEY: ''
  }
}

const ownerAccess = { getIdentity: async () => ({ email: 'owner@example.test' }) }

async function readAll(res: Response): Promise<Uint8Array> {
  const buf = await res.arrayBuffer()
  return new Uint8Array(buf)
}

describe('GET /v1/admin/export.csv', () => {
  it('requires admin auth, same as every other admin route', async () => {
    const res = await handleRequest(
      new Request('https://operator.test/v1/admin/export.csv?table=audit'),
      env(),
      { access: { getIdentity: async () => null } },
      { store: memoryStore(), now: NOW }
    )
    expect(res.status).toBe(401)
  })

  it('rejects an unknown table with 400', async () => {
    const res = await handleRequest(
      new Request('https://operator.test/v1/admin/export.csv?table=vault_keys'),
      env(),
      { access: ownerAccess },
      { store: memoryStore(), now: NOW }
    )
    expect(res.status).toBe(400)
  })

  it('streams a BOM-prefixed CSV with the right content type, filename and no-store, and audits one export row', async () => {
    const store = memoryStore()
    await store.audit('a-1', NOW, 'owner@example.test', 'revoke-license', null, 'jti-1')
    const res = await handleRequest(
      new Request('https://operator.test/v1/admin/export.csv?table=audit'),
      env(),
      { access: ownerAccess },
      { store, now: NOW }
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/csv')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="metis-operator-audit-20240830-0640.csv"')
    const bytes = await readAll(res)
    // UTF-8 BOM (EF BB BF) at the raw byte level; a standard TextDecoder strips it back out on
    // decode, so the BOM itself is only observable before decoding.
    expect([bytes[0], bytes[1], bytes[2]]).toEqual([0xef, 0xbb, 0xbf])
    const text = new TextDecoder().decode(bytes)
    expect(text).toContain('revoke-license')

    const auditRows = await store.listAudit(10, { action: 'export' })
    expect(auditRows).toHaveLength(1)
    expect(auditRows[0].detail).toContain('table audit format csv rows 1')
  })

  it('applies the actor filter from the query string', async () => {
    const store = memoryStore()
    await store.audit('a-1', NOW, 'owner@example.test', 'revoke-license', null, 'jti-1')
    await store.audit('a-2', NOW, 'system', 'platform.heartbeat', null, 'events 0')
    const res = await handleRequest(
      new Request('https://operator.test/v1/admin/export.csv?table=audit&actor=system'),
      env(),
      { access: ownerAccess },
      { store, now: NOW }
    )
    const text = new TextDecoder().decode(await readAll(res))
    expect(text).toContain('platform.heartbeat')
    expect(text).not.toContain('revoke-license')
  })
})

describe('GET /v1/admin/export.xlsx', () => {
  it('streams a workbook with the right content type and filename, and audits one export row', async () => {
    const store = memoryStore()
    await store.upsertSeat({
      device_id: 'dev-a',
      seat_hash: 'h',
      os: 'darwin',
      app_version: '1.8.5',
      first_seen: NOW,
      last_seen: NOW,
      country: 'CA',
      city: 'Longueuil',
      region: null,
      lat: null,
      lon: null,
      last_index_at: null,
      hostname: 'Example-MacBook-Pro',
      sso_email: 'admin@example.test',
      license: 'approved',
      approval: 'approved',
      license_jti: null
    })
    const res = await handleRequest(
      new Request('https://operator.test/v1/admin/export.xlsx?table=seats'),
      env(),
      { access: ownerAccess },
      { store, now: NOW }
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="metis-operator-seats-20240830-0640.xlsx"'
    )
    const bytes = await readAll(res)
    // ZIP local file header signature at byte 0 (PK\x03\x04).
    expect(bytes[0]).toBe(0x50)
    expect(bytes[1]).toBe(0x4b)
    expect(bytes[2]).toBe(0x03)
    expect(bytes[3]).toBe(0x04)

    const auditRows = await store.listAudit(10, { action: 'export' })
    expect(auditRows).toHaveLength(1)
    expect(auditRows[0].detail).toContain('table seats format xlsx rows 1')
  })

  it('rejects an unknown table with 400, same as the CSV route', async () => {
    const res = await handleRequest(
      new Request('https://operator.test/v1/admin/export.xlsx?table=nope'),
      env(),
      { access: ownerAccess },
      { store: memoryStore(), now: NOW }
    )
    expect(res.status).toBe(400)
  })

  it('E9: streams 6-sheet excom_pack Board Pack XLSX with EUR FX and zero PII', async () => {
    const store = memoryStore()
    await store.upsertSeat({
      device_id: 'dev-pack-1',
      seat_hash: 'h',
      os: 'darwin',
      app_version: '2.2.0',
      first_seen: NOW - 5 * 86_400_000,
      last_seen: NOW,
      country: 'FR',
      city: 'Paris',
      region: 'IDF',
      lat: 48.85,
      lon: 2.35,
      last_index_at: null,
      hostname: 'Board-Private-Laptop',
      sso_email: 'secret.exec@amaris.test',
      license: 'licensed',
      approval: 'approved',
      license_jti: null
    })
    const res = await handleRequest(
      new Request('https://operator.test/v1/admin/export.xlsx?table=excom_pack&days=30'),
      env(),
      { access: ownerAccess },
      { store, now: NOW }
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(res.headers.get('content-disposition')).toContain('metis-operator-excom_pack-')
    const bytes = await readAll(res)
    const text = new TextDecoder().decode(bytes)
    expect(text).toContain('Executive Summary')
    expect(text).toContain('BU Scorecard')
    expect(text).toContain('Countries')
    expect(text).toContain('AI Unit Economics')
    expect(text).toContain('Retention Cohorts')
    expect(text).toContain('Fleet Versions')
    expect(text).toContain('EUR')
    expect(text).not.toContain('secret.exec@amaris.test')
    expect(text).not.toContain('Board-Private-Laptop')
  })
})

describe('export read-cost rate limit (security review, medium)', () => {
  it('shares one admin-read-export bucket across csv and xlsx: 10 per minute, then 429 with retryAfterMs', async () => {
    const store = memoryStore()
    for (let i = 0; i < 10; i++) {
      const res = await handleRequest(
        new Request('https://operator.test/v1/admin/export.csv?table=audit'),
        env(),
        { access: ownerAccess },
        { store, now: NOW }
      )
      expect(res.status).toBe(200)
      await res.arrayBuffer()
    }
    const eleventh = await handleRequest(
      new Request('https://operator.test/v1/admin/export.xlsx?table=audit'),
      env(),
      { access: ownerAccess },
      { store, now: NOW }
    )
    expect(eleventh.status).toBe(429)
    const body = (await eleventh.json()) as { ok: boolean; error: string; retryAfterMs: number }
    expect(body.ok).toBe(false)
    expect(body.error).toBe('rate limited')
    expect(body.retryAfterMs).toBe(60_000)
  })

  it('rate-limits per admin email, not globally', async () => {
    const store = memoryStore()
    for (let i = 0; i < 10; i++) {
      const res = await handleRequest(
        new Request('https://operator.test/v1/admin/export.csv?table=audit'),
        env(),
        { access: ownerAccess },
        { store, now: NOW }
      )
      await res.arrayBuffer()
    }
    const otherAdmin = { getIdentity: async () => ({ email: 'admin@example.test' }) }
    const res = await handleRequest(
      new Request('https://operator.test/v1/admin/export.csv?table=audit'),
      env(),
      { access: otherAdmin },
      { store, now: NOW }
    )
    expect(res.status).toBe(200)
  })
})
