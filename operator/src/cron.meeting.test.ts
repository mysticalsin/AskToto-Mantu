import { describe, expect, it, vi } from 'vitest'
import { runNightly } from './cron'
import type { D1DatabaseLike } from './d1'
import { MEETING_CLAIM_MIGRATIONS, TICK_BATCH_LIMIT } from './meeting-claims'
import { END_AT, SUMMARY, endedMeeting } from './meeting-delivery-test-kit'
import { deliverSession } from './meeting-delivery'
import { T0, enrol, mkey, one, rows, sk, type Kit } from './meeting-claims-test-kit'
import { memoryStore } from './store'
import { TEST_VAULT_KEY } from './test-fixtures'
import { sqliteD1, usageDb } from './usage-test-kit'

const emailFor = async () => null

/** A node:sqlite D1 holding the usage tables and the CAP-41 meeting tables, as the migrated Operator will. */
function migratedKit(): Kit {
  const raw = usageDb()
  for (const stmt of MEETING_CLAIM_MIGRATIONS) raw.exec(stmt)
  return { raw, db: sqliteD1(raw) }
}

const users = [{ userId: 'ada@example.test', name: 'Ada Example', delivery: 'vault' as const, deviceId: 'device-ada-0001' }]
const meetingLines = (log: ReturnType<typeof vi.fn>) =>
  log.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((l) => l.t === 'meeting-retention')

describe('runNightly meeting retention sweep (CAP-41)', () => {
  it('purges an expired session chunks, packages and join link, keeps audit rows, and leaves a live session', async () => {
    const kit = migratedKit()
    const { meetingKey } = await endedMeeting(kit, users, 1)
    await deliverSession(kit.db, { now: END_AT + 60_000, meetingKey, summary: SUMMARY, vaultKey: TEST_VAULT_KEY, emailFor })
    await enrol(kit.db, { userId: 'dan@example.test', now: T0, meetingKey: mkey(9), joinUrlSealed: new TextEncoder().encode('SEALED') })
    expect(rows(kit.raw, 'SELECT * FROM meeting_transcript_chunks')).toHaveLength(2)
    expect(rows(kit.raw, 'SELECT * FROM meeting_deliveries')).toHaveLength(1)
    const until = one<{ retention_until: number }>(kit.raw, 'SELECT retention_until FROM meeting_sessions WHERE meeting_key = ?', meetingKey)
    expect(until?.retention_until).toBeGreaterThan(END_AT)

    const log = vi.fn()
    const early = await runNightly(memoryStore(), kit.db, (until?.retention_until ?? 0) - 1, log)
    expect(early.meetingRetention).toEqual({ ok: true, purged: 0 })
    expect(rows(kit.raw, 'SELECT * FROM meeting_transcript_chunks')).toHaveLength(2)

    const out = await runNightly(memoryStore(), kit.db, (until?.retention_until ?? 0) + 1, log)
    expect(out.meetingRetention).toEqual({ ok: true, purged: 1 })
    expect(out.reconciled).toHaveLength(2)
    for (const table of ['meeting_transcript_chunks', 'meeting_deliveries', 'meeting_gaps'])
      expect(rows(kit.raw, `SELECT * FROM ${table}`), table).toHaveLength(0)
    expect(rows(kit.raw, 'SELECT meeting_key FROM meeting_sessions WHERE meeting_key = ?', meetingKey)).toHaveLength(0)
    expect(rows(kit.raw, 'SELECT * FROM meeting_claims WHERE meeting_key = ?', meetingKey)).toHaveLength(0)
    // The unrelated, never-ended session keeps its sealed join link.
    expect(one(kit.raw, 'SELECT join_url_sealed FROM meeting_sessions WHERE meeting_key = ?', sk(mkey(9), 'org-example'))).not.toBeUndefined()
    const events = rows<{ event: string }>(kit.raw, 'SELECT event FROM meeting_audit WHERE meeting_key = ?', meetingKey).map((r) => r.event)
    expect(events).toEqual(expect.arrayContaining(['intent', 'acquire', 'leave', 'retention_delete']))
    const lines = meetingLines(log)
    expect(lines.at(-1)).toEqual({ t: 'meeting-retention', ok: true, purged: 1 })
    expect(JSON.stringify(lines)).not.toContain('m1:')
  })

  it('a database without the meeting tables still completes the run and logs not migrated', async () => {
    const log = vi.fn()
    const out = await runNightly(memoryStore(), sqliteD1(usageDb()), T0, log)
    expect(out.meetingRetention).toMatchObject({ ok: false, error: 'not migrated' })
    expect(meetingLines(log)).toEqual([{ t: 'meeting-retention', ok: false, error: 'not migrated' }])
    expect(out.retention).toBe(true)
    expect(out.reconciled.every((r) => r.ok)).toBe(true)
  })

  it('a sweep error is contained and reconcile still runs', async () => {
    const kit = migratedKit()
    const failing: D1DatabaseLike = {
      ...kit.db,
      prepare(sql: string) {
        if (sql.includes('meeting_sessions')) throw new Error('D1_ERROR: storage unavailable')
        return kit.db.prepare(sql)
      }
    }
    const log = vi.fn()
    const out = await runNightly(memoryStore(), failing, T0, log)
    expect(out.meetingRetention).toMatchObject({ ok: false, error: 'meeting retention failed' })
    expect(meetingLines(log)).toEqual([{ t: 'meeting-retention', ok: false, error: 'meeting retention failed' }])
    expect(out.reconciled).toHaveLength(2)
    expect(out.reconciled.every((r) => r.ok)).toBe(true)
  })

  it('drains a backlog larger than one sweep batch in a single run', async () => {
    const kit = migratedKit()
    const total = TICK_BATCH_LIMIT + 5
    for (let n = 1; n <= total; n++) await enrol(kit.db, { userId: 'ada@example.test', now: T0, meetingKey: mkey(n) })
    kit.raw.exec(`UPDATE meeting_sessions SET state = 'ended', retention_until = ${T0 + 1}`)
    const out = await runNightly(memoryStore(), kit.db, T0 + 2, vi.fn())
    expect(out.meetingRetention).toEqual({ ok: true, purged: total })
    expect(rows(kit.raw, 'SELECT * FROM meeting_sessions')).toHaveLength(0)
  })
})
