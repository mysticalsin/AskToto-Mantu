import { describe, expect, it, vi } from 'vitest'
import { runNightly } from './cron'
import type { D1DatabaseLike } from './d1'
import { utcMidnight } from './meters'
import { looksLikeSecret } from './redact'
import { memoryStore } from './store'
import { listUsageDay } from './usage-reconcile'
import { putAsk, sqliteD1, usageDb } from './usage-test-kit'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = 1_800_000_000_000 + 3 * 60 * 60 * 1000
const TODAY = utcMidnight(NOW)

function loggedPurge(log: { mock: { calls: unknown[][] } }): Record<string, unknown> | undefined {
  return log.mock.calls
    .map((call) => call[0] as Record<string, unknown>)
    .find((line) => line.t === 'feedback-purge')
}

describe('runNightly (G81)', () => {
  it('runNightly reconciles yesterday and today after retention', async () => {
    const raw = usageDb()
    putAsk(raw, {
      id: 'y',
      device_id: 'cron-device-0001',
      ts: TODAY - 100,
      input_tokens: 10,
      output_tokens: 5,
      path_tag: 'portal-cf'
    })
    putAsk(raw, {
      id: 't',
      device_id: 'cron-device-0001',
      ts: TODAY + 100,
      input_tokens: 1,
      output_tokens: 1,
      path_tag: 'portal-direct'
    })
    const db = sqliteD1(raw)
    const log = vi.fn()
    const out = await runNightly(memoryStore(), db, NOW, log)
    expect(out.retention).toBe(true)
    expect(out.reconciled).toEqual([
      { day: TODAY - DAY_MS, ok: true, seats: 1, drift: 15 },
      { day: TODAY, ok: true, seats: 1, drift: 2 }
    ])
    expect((await listUsageDay(db, TODAY - DAY_MS))[0]).toMatchObject({ used: 15 })
    expect((await listUsageDay(db, TODAY))[0]).toMatchObject({ used: 2 })
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ t: 'reconcile', ok: true }))
  })

  it('a reconcile failure is logged and does not throw', async () => {
    const log = vi.fn()
    const out = await runNightly(memoryStore(), sqliteD1(usageDb({ withUsage: false })), NOW, log)
    expect(out.reconciled.every((r) => !r.ok)).toBe(true)
    const lines = log.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((l) => l.t === 'reconcile')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatchObject({ t: 'reconcile', ok: false, error: 'not migrated' })
    expect(looksLikeSecret(JSON.stringify(lines))).toBe(false)
  })

  it('a retention failure is logged and reconcile still runs', async () => {
    const store = memoryStore()
    store.pruneTable = async () => {
      throw new Error('boom')
    }
    const log = vi.fn()
    const out = await runNightly(store, sqliteD1(usageDb()), NOW, log)
    expect(out.retention).toBe(false)
    expect(out.reconciled).toHaveLength(2)
    expect(log).toHaveBeenCalledWith({ t: 'retention', ok: false, error: 'retention failed' })
  })

  it('works without a usable DB handle (logs, never throws)', async () => {
    const log = vi.fn()
    const out = await runNightly(memoryStore(), undefined, NOW, log)
    expect(out.reconciled.every((r) => !r.ok)).toBe(true)
  })

  it('does not sweep meeting rows or return meeting fields', async () => {
    const log = vi.fn()
    const out = await runNightly(memoryStore(), undefined, NOW, log)
    expect(Object.keys(out).sort()).toEqual(['reconciled', 'retention'])
    const tags = log.mock.calls.map((call) => (call[0] as { t?: string }).t)
    expect(tags.every((tag) => tag === 'retention' || tag === 'reconcile')).toBe(true)
    expect(JSON.stringify(log.mock.calls)).not.toContain('meeting-')
  })

  it('logs not migrated when feedback tables are absent and still returns the head shape', async () => {
    const raw = usageDb()
    raw.exec('DROP TABLE feedback_blobs')
    raw.exec('DROP TABLE feedback_reports')
    const log = vi.fn()
    const out = await runNightly(memoryStore(), sqliteD1(raw), NOW, log)
    expect(Object.keys(out).sort()).toEqual(['reconciled', 'retention'])
    expect(out.retention).toBe(true)
    expect(out.reconciled).toHaveLength(2)
    const purge = loggedPurge(log)
    expect(purge).toEqual({ t: 'feedback-purge', ok: false, error: 'not migrated' })
    expect(JSON.stringify(log.mock.calls)).not.toContain('meeting-')
    expect(JSON.stringify(log.mock.calls)).not.toContain('feedback_blobs')
  })

  it('a purge failure stays off the log and does not drop reconciliation', async () => {
    const secret = 'boom-token-not-for-logs'
    const statement = {
      bind() {
        return statement
      },
      async first() {
        return null
      },
      async all() {
        return { results: [] }
      },
      async run() {
        throw new Error(secret)
      }
    }
    const db = { prepare: () => statement } as D1DatabaseLike
    const log = vi.fn()
    const out = await runNightly(memoryStore(), db, NOW, log)
    expect(out.retention).toBe(true)
    expect(out.reconciled.every((row) => row.ok)).toBe(true)
    const purge = loggedPurge(log)
    expect(purge).toEqual({ t: 'feedback-purge', ok: false, error: 'feedback purge failed' })
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret)
    expect(JSON.stringify(log.mock.calls)).not.toContain('meeting-')
  })

  it('a non-Error throw that names a missing table is not migrated', async () => {
    const statement = {
      bind() {
        return statement
      },
      async first() {
        return null
      },
      async all() {
        return { results: [] }
      },
      async run() {
        throw { toString: () => 'no such table: feedback_reports' }
      }
    }
    const db = { prepare: () => statement } as D1DatabaseLike
    const log = vi.fn()
    const out = await runNightly(memoryStore(), db, NOW, log)
    expect(out.reconciled).toHaveLength(2)
    const purge = loggedPurge(log)
    expect(purge).toEqual({ t: 'feedback-purge', ok: false, error: 'not migrated' })
    expect(JSON.stringify(purge)).not.toContain('feedback_reports')
  })
})
