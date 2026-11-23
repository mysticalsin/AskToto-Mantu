import { describe, expect, it } from 'vitest'
import { handleRequest, type Env } from '../index'
import { memoryStore } from '../store'
import { TEST_ADMIN_EMAILS, TEST_INGEST_SECRET, TEST_PROMPT_KEY } from '../test-fixtures'

const NOW = 1_725_000_000_000

function env(): Env {
  return {
    OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET,
    OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
    ADMIN_EMAILS: TEST_ADMIN_EMAILS,
    OPERATOR_SKILL_PRIVATE_KEY: 'unused'
  }
}

function post(body: unknown): Request {
  return new Request('https://operator.test/v1/product-reports', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body)
  })
}

describe('POST /v1/product-reports', () => {
  it('rejects a payload that carries a transcript field and does not store it', async () => {
    const store = memoryStore()
    const res = await handleRequest(
      post({
        kind: 'bug',
        title: 'Closed',
        body: 'The window closed',
        transcript: 'the meeting said the number'
      }),
      env(),
      {},
      { store, now: NOW }
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ ok: false })
    expect(await store.listAudit(10)).toEqual([])
  })

  it('stores title, kind, body, note, and the redacted diagnostic for an admin to read', async () => {
    const store = memoryStore()
    const res = await handleRequest(
      post({
        kind: 'bug',
        title: 'Closed',
        body: 'The window closed',
        note: 'Once',
        log: {
          version: '2.12.0',
          os: 'darwin',
          lines: ['boot ok', 'Authorization: Bearer abcdefghijklmnop']
        }
      }),
      env(),
      {},
      { store, now: NOW }
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    const rows = await store.listAudit(10, { action: 'product-report' })
    expect(rows).toHaveLength(1)
    const stored = JSON.parse(rows[0].detail) as {
      kind: string
      title: string
      body: string
      note?: string
      log?: { version: string; os: string; lines: string[] }
    }
    expect(stored).toEqual({
      kind: 'bug',
      title: 'Closed',
      body: 'The window closed',
      note: 'Once',
      log: { version: '2.12.0', os: 'darwin', lines: ['boot ok'] }
    })
    expect(JSON.stringify(stored)).not.toMatch(/Bearer|transcript|recording|credential|token|authorization/i)
  })
})
