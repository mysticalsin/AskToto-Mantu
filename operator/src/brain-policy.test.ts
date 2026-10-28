import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import type { D1DatabaseLike } from './d1'
import {
  BRAIN_POLICY_MIGRATIONS,
  readBrainFilterReport,
  readBrainPolicy,
  signBrainPolicy,
  verifyBrainPolicySignature,
  writeBrainPolicy
} from './brain-policy'
import { memoryStore } from './store'
import { DEFAULT_BRAIN_POLICY_BODY } from '../../src/shared/brain-policy'
import { encodeFilterEvent } from '../../src/shared/brain-filter-event'

const NOW = 1_725_000_000_000
const SECRET = 'test-brain-policy-secret'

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

function freshDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  for (const stmt of BRAIN_POLICY_MIGRATIONS) db.exec(stmt)
  return db
}

describe('brain policy schema and migration', () => {
  it('creates exactly the policy and history tables, idempotently', () => {
    const db = freshDb()
    for (const stmt of BRAIN_POLICY_MIGRATIONS) db.exec(stmt)
    const cols = (t: string) =>
      (db.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>).map((c) => c.name)
    expect(cols('brain_policy')).toEqual(['id', 'policy_json', 'updated_at', 'updated_by'])
    expect(cols('brain_policy_history')).toEqual(['version', 'policy_json', 'updated_by'])
  })

  it('schema-alter.sql carries the same two statements (a table only the migration runner would otherwise miss)', async () => {
    const { readFileSync } = await import('node:fs')
    const sql = readFileSync(new URL('../schema-alter.sql', import.meta.url), 'utf8').replace(/\s+/g, ' ')
    for (const stmt of BRAIN_POLICY_MIGRATIONS) expect(sql).toContain(stmt.replace(/\s+/g, ' '))
  })
})

describe('readBrainPolicy / writeBrainPolicy', () => {
  it('is null (not managed) with no DB, on an empty table and on a corrupt row', async () => {
    expect(await readBrainPolicy(undefined)).toBeNull()
    const raw = freshDb()
    const db = sqliteD1(raw)
    expect(await readBrainPolicy(db)).toBeNull()
    raw.prepare("INSERT INTO brain_policy VALUES ('fleet', '{not json', 1, 'x')").run()
    expect(await readBrainPolicy(db)).toBeNull()
    raw
      .prepare('UPDATE brain_policy SET policy_json = ?')
      .run(
        JSON.stringify({
          ...DEFAULT_BRAIN_POLICY_BODY,
          confidential: 'include',
          version: 1,
          updatedAt: 1,
          updatedBy: 'x'
        })
      )
    expect(await readBrainPolicy(db)).toBeNull()
  })

  it('writes and reads back, stamping version, time and actor, and keeps history', async () => {
    const raw = freshDb()
    const db = sqliteD1(raw)
    const r = await writeBrainPolicy(
      db,
      { ...DEFAULT_BRAIN_POLICY_BODY, brainRetentionMonths: 6 },
      'owner@example.test',
      NOW
    )
    expect(r.ok).toBe(true)
    expect(await readBrainPolicy(db)).toMatchObject({
      version: NOW,
      updatedBy: 'owner@example.test',
      brainRetentionMonths: 6
    })
    expect((raw.prepare('SELECT COUNT(*) AS n FROM brain_policy_history').get() as { n: number }).n).toBe(1)
  })

  it('moves the version forward even on a same-millisecond re-save', async () => {
    const db = sqliteD1(freshDb())
    await writeBrainPolicy(db, DEFAULT_BRAIN_POLICY_BODY, 'a@example.test', NOW)
    const second = await writeBrainPolicy(db, { ...DEFAULT_BRAIN_POLICY_BODY, coaching: false }, 'a@example.test', NOW)
    expect(second.ok && second.policy.version).toBe(NOW + 1)
  })

  it('refuses every loosening or malformed body, writing nothing', async () => {
    const raw = freshDb()
    const db = sqliteD1(raw)
    const bad: unknown[] = [
      { ...DEFAULT_BRAIN_POLICY_BODY, brainRetentionMonths: 25 },
      { ...DEFAULT_BRAIN_POLICY_BODY, recruitingRetentionMonths: 24 },
      { ...DEFAULT_BRAIN_POLICY_BODY, confidential: 'include' },
      { ...DEFAULT_BRAIN_POLICY_BODY, employment: 'maybe' },
      { ...DEFAULT_BRAIN_POLICY_BODY, enabled: 'yes' },
      { enabled: true },
      null
    ]
    for (const body of bad) expect((await writeBrainPolicy(db, body, 'o@example.test', NOW)).ok).toBe(false)
    expect(await readBrainPolicy(db)).toBeNull()
    expect((raw.prepare('SELECT COUNT(*) AS n FROM brain_policy_history').get() as { n: number }).n).toBe(0)
    expect(await writeBrainPolicy(undefined, DEFAULT_BRAIN_POLICY_BODY, 'o', NOW)).toEqual({
      ok: false,
      error: 'db unbound'
    })
  })

  it('a tightening-only sequence of saves is always accepted, and a signature verifies only for its own document', async () => {
    const db = sqliteD1(freshDb())
    const w = await writeBrainPolicy(
      db,
      { ...DEFAULT_BRAIN_POLICY_BODY, brainRetentionMonths: 12 },
      'o@example.test',
      NOW
    )
    if (!w.ok) throw new Error('write failed')
    const sig = await signBrainPolicy(SECRET, w.policy)
    expect(await verifyBrainPolicySignature(SECRET, w.policy, sig)).toBe(true)
    expect(await verifyBrainPolicySignature(SECRET, { ...w.policy, brainRetentionMonths: 24 }, sig)).toBe(false)
  })
})

describe('readBrainFilterReport', () => {
  it('sums counts and skip reasons, ignores other kinds, bad details and old events, and holds no content', async () => {
    const store = memoryStore()
    const ev = (id: string, ts: number, detail: string | null, kind = 'brain_filter') =>
      store.insertEvent({ id, ts, kind, actor: null, device_id: 'd', country: null, detail })
    await ev(
      '1',
      NOW - 1000,
      encodeFilterEvent({
        kind: 'filtered',
        counts: { special: 2, personal: 1, protected: 0, contact: 3, evidence: 1, outofscope: 0, kept: 9, dropped: 4 }
      })
    )
    await ev(
      '2',
      NOW - 2000,
      encodeFilterEvent({
        kind: 'filtered',
        counts: { special: 1, personal: 0, protected: 2, contact: 0, evidence: 0, outofscope: 1, kept: 5, dropped: 2 }
      })
    )
    await ev('3', NOW - 3000, encodeFilterEvent({ kind: 'skipped', reason: 'confidential' }))
    await ev('4', NOW - 4000, 's:employment_excluded')
    await ev('5', NOW - 5000, 's:made up reason with a name')
    await ev('6', NOW - 6000, 'f:special=1,secretname=4,kept=x')
    await ev('7', NOW - 40 * 86_400_000, 's:personal')
    await ev('8', NOW - 1000, 's:personal', 'voice_action')
    const r = await readBrainFilterReport(store, NOW)
    expect(r.filtered).toBe(3)
    expect(r.skipped).toBe(2)
    expect(r.categories).toMatchObject({
      special: 4,
      personal: 1,
      protected: 2,
      contact: 3,
      evidence: 1,
      outofscope: 1,
      kept: 14,
      dropped: 6
    })
    expect(r.skippedByReason).toMatchObject({ confidential: 1, employment_excluded: 1, personal: 0 })
    expect(Object.keys(r).sort()).toEqual(['categories', 'filtered', 'skipped', 'skippedByReason', 'windowDays'])
  })
})
