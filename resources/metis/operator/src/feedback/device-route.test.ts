import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import type { D1DatabaseLike } from '../d1'
import { hmacHex } from '../hmac'
import { sha256Hex } from '../crypto'
import { memoryStore, type OperatorStore } from '../store'
import { migratedDb, sqliteD1 } from '../test-d1'
import {
  TEST_ADMIN_EMAILS,
  TEST_INGEST_SECRET,
  TEST_OWNER_EMAIL,
  TEST_PROMPT_KEY,
  TEST_TEAM_DOMAIN
} from '../test-fixtures'
import { handleRequest, type Env } from '../index'
import { ingestCanonical, OPERATOR_HMAC_HEADERS } from '../../../src/shared/operator-hmac'
import { readFeedbackBody, FEEDBACK_DAILY_MAX, FEEDBACK_DAILY_WINDOW_MS } from './device-route'
import type { FeedbackNotifier } from './notifier'

const DAY = 24 * 60 * 60 * 1000
const NOW = 1_800_000_000_000
const DEVICE = 'device-feedback-0001'

function reportId(n: number): string {
  return `11111111-1111-4111-8111-${n.toString(16).padStart(12, '0')}`
}

function report(n = 1, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 1,
    reportId: reportId(n),
    kind: 'bug',
    text: 'The overlay froze after a click.',
    createdAt: '2026-11-27T12:00:00.000Z',
    app: { version: '2.20.0', packaged: true, platform: 'darwin', arch: 'arm64', osVersion: '15.0' },
    crash: null,
    diagnostics: null,
    screenshot: null,
    ...extra
  }
}

function openDb(): { raw: DatabaseSync; db: D1DatabaseLike } {
  const raw = migratedDb()
  return { raw, db: sqliteD1(raw) }
}

function env(db: D1DatabaseLike, overrides: Partial<Env> = {}): Env {
  return {
    OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET,
    OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
    ADMIN_EMAILS: TEST_ADMIN_EMAILS,
    OWNER_EMAILS: TEST_OWNER_EMAIL,
    TEAM_DOMAIN: TEST_TEAM_DOMAIN,
    OPERATOR_SKILL_PRIVATE_KEY: '',
    DB: db,
    ...overrides
  }
}

async function signed(bodyText: string, now: number, nonce: string, method = 'POST'): Promise<Request> {
  const ts = String(now)
  const sig = await hmacHex(TEST_INGEST_SECRET, ingestCanonical(ts, nonce, DEVICE, await sha256Hex(bodyText)))
  return new Request('https://operator.test/v1/feedback', {
    method,
    headers: {
      'content-type': 'application/json',
      [OPERATOR_HMAC_HEADERS.ts]: ts,
      [OPERATOR_HMAC_HEADERS.nonce]: nonce,
      [OPERATOR_HMAC_HEADERS.device]: DEVICE,
      [OPERATOR_HMAC_HEADERS.sig]: sig
    },
    body: method === 'GET' ? undefined : bodyText
  })
}

function recorder(): { notifier: FeedbackNotifier; calls: Array<{ kind: string }> } {
  const calls: Array<{ kind: string }> = []
  return { calls, notifier: { async notify(notice) { calls.push(notice) } } }
}

async function post(
  raw: DatabaseSync,
  body: Record<string, unknown>,
  opts: {
    now?: number
    nonce?: string
    store?: OperatorStore
    env?: Partial<Env>
    notifier?: FeedbackNotifier
  } = {}
): Promise<Response> {
  const now = opts.now ?? NOW
  const req = await signed(JSON.stringify(body), now, opts.nonce ?? `nonce-${String(body.reportId)}`)
  return handleRequest(req, env(sqliteD1(raw), opts.env), {}, {
    store: opts.store ?? memoryStore(),
    now,
    feedbackNotifier: opts.notifier
  })
}

function count(raw: DatabaseSync): number {
  return Number((raw.prepare('SELECT COUNT(*) AS n FROM feedback_reports').get() as { n: number }).n)
}

describe('POST /v1/feedback', () => {
  it('stores a signed report once and answers received for the same id', async () => {
    const { raw } = openDb()
    const { notifier, calls } = recorder()
    const store = memoryStore()
    const first = await post(raw, report(1), { store, notifier, nonce: 'nonce-a' })
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ ok: true, reportId: reportId(1), status: 'received' })
    expect(count(raw)).toBe(1)
    expect(calls).toEqual([{ kind: 'bug' }])
    const again = await post(raw, report(1), { store, notifier, nonce: 'nonce-b' })
    expect(again.status).toBe(200)
    expect(await again.json()).toEqual({ ok: true, reportId: reportId(1), status: 'received' })
    expect(count(raw)).toBe(1)
    expect(calls).toEqual([{ kind: 'bug' }])
    const row = raw.prepare('SELECT device_id, license_jti, text, purge_after FROM feedback_reports').get() as {
      device_id: string
      license_jti: string | null
      text: string
      purge_after: number
    }
    expect(row.device_id).toBe(DEVICE)
    expect(row.license_jti).toBeNull()
    expect(row.text).toContain('overlay froze')
    expect(row.purge_after).toBe(NOW + 180 * DAY)
  })

  it('refuses a missing signature, an unknown key, and a non-POST', async () => {
    const { raw, db } = openDb()
    const store = memoryStore()
    const unsigned = new Request('https://operator.test/v1/feedback', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(report(1))
    })
    expect((await handleRequest(unsigned, env(db), {}, { store, now: NOW })).status).toBe(401)
    const extra = await post(raw, { ...report(2), extra: true }, { store, nonce: 'nonce-extra' })
    expect(extra.status).toBe(400)
    expect(await extra.json()).toEqual({ ok: false, error: 'invalid report' })
    const get = await signed('', NOW, 'nonce-get', 'GET')
    expect((await handleRequest(get, env(db), {}, { store, now: NOW })).status).toBe(405)
    expect(count(raw)).toBe(0)
  })

  it('returns 413 for a 1.7 MB body and for a stream one byte over the cap', async () => {
    const { raw, db } = openDb()
    const big = 'x'.repeat(1_700_000)
    const req = new Request('https://operator.test/v1/feedback', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: big
    })
    const tooBig = await handleRequest(req, env(db), {}, { store: memoryStore(), now: NOW })
    expect(tooBig.status).toBe(413)
    expect(await tooBig.json()).toEqual({ ok: false, error: 'Request is too large.' })
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(1_600_001))
        controller.close()
      }
    })
    const streamed = new Request('https://operator.test/v1/feedback', {
      method: 'POST',
      body: stream,
      duplex: 'half'
    } as RequestInit)
    expect(await readFeedbackBody(streamed)).toBeNull()
    expect(count(raw)).toBe(0)
  })

  it('rate limits the 6th request in the window and the 21st in a day', async () => {
    expect(FEEDBACK_DAILY_MAX).toBe(20)
    expect(FEEDBACK_DAILY_WINDOW_MS).toBe(DAY)
    const { raw } = openDb()
    const store = memoryStore()
    const { notifier } = recorder()
    for (let i = 1; i <= 6; i++) {
      const res = await post(raw, report(i), { store, notifier, nonce: `win-${i}` })
      expect(res.status).toBe(i === 6 ? 429 : 200)
      if (i === 6) expect(await res.json()).toMatchObject({ ok: false, retryAfterMs: 60_000 })
    }
    expect(count(raw)).toBe(5)
    const daily = memoryStore()
    for (let i = 1; i <= 21; i++) {
      const now = NOW + (i - 1) * 61_000
      const res = await post(raw, report(100 + i), { store: daily, notifier, now, nonce: `day-${i}` })
      expect(res.status).toBe(i === 21 ? 429 : 200)
      if (i === 21) expect((await res.json()).retryAfterMs).toBe(DAY)
    }
    expect(count(raw)).toBe(25)
  })

  it('returns 503 when feedback is disabled and writes nothing', async () => {
    const { raw } = openDb()
    const res = await post(raw, report(1), { env: { FEEDBACK_DISABLED: '1' }, nonce: 'off' })
    expect(res.status).toBe(503)
    expect(count(raw)).toBe(0)
  })

  it('notifies once per 15 minutes and still returns 200 when the notifier throws', async () => {
    const { raw } = openDb()
    const store = memoryStore()
    const { notifier, calls } = recorder()
    expect((await post(raw, report(1), { store, notifier, nonce: 'mail-1' })).status).toBe(200)
    expect((await post(raw, report(2), { store, notifier, nonce: 'mail-2' })).status).toBe(200)
    expect(calls).toEqual([{ kind: 'bug' }])
    expect(JSON.stringify(calls)).not.toContain('overlay froze')
    expect(JSON.stringify(calls)).not.toContain(DEVICE)
    const boom = await post(raw, report(3), {
      store: memoryStore(),
      nonce: 'mail-3',
      now: NOW + 16 * 60 * 1000,
      notifier: {
        async notify() {
          throw new Error('mail down')
        }
      }
    })
    expect(boom.status).toBe(200)
    expect(count(raw)).toBe(3)
  })

  it('restores blobs lost on the first write without a second notice or a new retention clock', async () => {
    const { raw } = openDb()
    const store = memoryStore()
    const { notifier, calls } = recorder()
    const body = report(7, {
      diagnostics: {
        files: [
          {
            name: 'app.log',
            sha256: 'ab'.repeat(32),
            redactions: 0,
            text: 'boot-sequence-line'
          }
        ]
      }
    })
    expect((await post(raw, body, { store, notifier, nonce: 'blob-1' })).status).toBe(200)
    raw.prepare('DELETE FROM feedback_blobs').run()
    const later = NOW + 10 * DAY
    expect((await post(raw, body, { store, notifier, now: later, nonce: 'blob-2' })).status).toBe(200)
    expect(count(raw)).toBe(1)
    const blob = raw.prepare('SELECT body, purge_after FROM feedback_blobs').get() as {
      body: string
      purge_after: number
    }
    expect(blob.body).toContain('boot-sequence-line')
    expect(blob.purge_after).toBe(NOW + 90 * DAY)
    expect(calls).toEqual([{ kind: 'bug' }])
  })

  it('still returns received when the notification coalesce check throws', async () => {
    const { raw } = openDb()
    const store = memoryStore()
    const hit = store.hitRate.bind(store)
    store.hitRate = async (key, now, windowMs, max) => {
      if (key === 'feedback-notify') throw new Error('coalesce down')
      return hit(key, now, windowMs, max)
    }
    const res = await post(raw, report(8), { store, nonce: 'coalesce-down' })
    expect(res.status).toBe(200)
    expect(count(raw)).toBe(1)
  })
})
