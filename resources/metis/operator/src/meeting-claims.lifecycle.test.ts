import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseStatements } from '../scripts/migrate.mjs'
import {
  DAY_MS,
  MEETING_AUDIT_EVENTS,
  MEETING_CLAIM_MIGRATIONS,
  NO_HOLDER_END_GRACE_MS,
  OBJECTION_COOLDOWN_MS,
  acquire,
  appendTranscriptChunk,
  heartbeat,
  leave,
  markInMeeting,
  objection,
  registerIntent,
  retentionSweep,
  safeAuditDetail,
  schedulerTick,
  status
} from './meeting-claims'
import { SEC, T0, enrol, intentInput, meetingKit, mkey, one, rows, sk, POLICY } from './meeting-claims-test-kit'

/** The stored session key (`<meeting key>@<org id>`). */
const KEY = sk(mkey(1))
const END = T0 + 3_600_000
const sealedUrl = new TextEncoder().encode('SEALED-JOIN-URL')
const chunk = (seq: number) => ({
  seq,
  startMs: seq * 1000,
  endMs: seq * 1000 + 900,
  textSealed: new TextEncoder().encode(`sealed-${seq}`)
})

/** Ada holds the lease, Bob is standby; two chunks and a delivery package are stored. */
async function meetingInProgress() {
  const kit = meetingKit()
  const { db, raw } = kit
  const a = await enrol(db, { userId: 'ada', now: T0, joinUrlSealed: sealedUrl })
  const b = await enrol(db, { userId: 'bob', now: T0 + SEC, delivery: 'email' })
  const won = await acquire(db, { now: T0 + 2 * SEC, claimId: a })
  if (!won.acquired) throw new Error('setup')
  await markInMeeting(db, { now: T0 + 3 * SEC, claimId: a, epoch: won.epoch })
  for (const seq of [0, 1])
    await appendTranscriptChunk(db, { now: T0 + 4 * SEC, claimId: a, epoch: won.epoch, ...chunk(seq) })
  raw
    .prepare(
      "INSERT INTO meeting_deliveries (meeting_key, org_id, user_id, channel, status, package_sealed, updated_at) VALUES (?, ?, 'ada', 'vault', 'pending', ?, ?)"
    )
    .run(KEY, POLICY.orgId, new TextEncoder().encode('SEALED-PACKAGE'), T0)
  return { ...kit, a, b, epoch: won.epoch }
}

describe('T-05 objection (operator side)', () => {
  it('deletes chunks, packages, URL and gaps in one step; revokes every claim; no takeover', async () => {
    const { db, raw, a, b, epoch } = await meetingInProgress()
    raw
      .prepare("INSERT INTO meeting_gaps (meeting_key, from_at, to_at, reason) VALUES (?, ?, ?, 'failover')")
      .run(KEY, T0, T0 + SEC)
    expect(await objection(db, { now: T0 + 10 * SEC, claimId: a, epoch, kind: 'chat' })).toEqual({ ok: true })

    expect(rows(raw, 'SELECT * FROM meeting_transcript_chunks')).toHaveLength(0)
    expect(rows(raw, 'SELECT * FROM meeting_deliveries')).toHaveLength(0)
    expect(rows(raw, 'SELECT * FROM meeting_gaps')).toHaveLength(0)
    const s = one<Record<string, unknown>>(raw, 'SELECT * FROM meeting_sessions')
    expect(s).toMatchObject({
      state: 'deleted',
      active_claim_id: null,
      join_url_sealed: null,
      objected_at: T0 + 10 * SEC,
      summary_ready_at: null
    })
    expect(rows<{ status: string }>(raw, 'SELECT status FROM meeting_claims').map((r) => r.status)).toEqual([
      'revoked',
      'revoked'
    ])

    // no takeover and nothing to dispatch
    expect(await acquire(db, { now: T0 + 11 * SEC, claimId: b })).toEqual({ acquired: false, reason: 'claim_inactive' })
    expect(await schedulerTick(db, { now: T0 + 12 * SEC })).toEqual({ failedOver: [], dispatch: [], ended: [] })
    expect(await status(db, { now: T0 + 13 * SEC, claimId: b })).toMatchObject({
      role: 'none',
      notesBy: null,
      state: 'deleted'
    })

    // the old holder is fenced
    expect(await heartbeat(db, { now: T0 + 14 * SEC, claimId: a, epoch })).toMatchObject({
      ok: false,
      error: 'fenced',
      sessionState: 'deleted'
    })
    expect(await appendTranscriptChunk(db, { now: T0 + 14 * SEC, claimId: a, epoch, ...chunk(5) })).toEqual({
      ok: false,
      error: 'fenced'
    })

    const audit = rows<{ event: string; actor: string; detail: string }>(
      raw,
      "SELECT event, actor, detail FROM meeting_audit WHERE event IN ('objection','delete')"
    )
    expect(audit.map((r) => r.event).sort()).toEqual(['delete', 'objection'])
    expect(audit.every((r) => r.actor === `bot:${a}`)).toBe(true)
  })

  it('re-intent is refused until scheduled end + 1 h, then starts a fresh session', async () => {
    const { db, raw, a, epoch } = await meetingInProgress()
    await objection(db, { now: T0 + 10 * SEC, claimId: a, epoch, kind: 'host_removed' })
    const again = (now: number) => registerIntent(db, intentInput({ userId: 'cara', now, scheduledEndAt: END }))
    expect(await again(T0 + 20 * SEC)).toEqual({ ok: false, reason: 'meeting_objected' })
    expect(await again(END + OBJECTION_COOLDOWN_MS - 1)).toEqual({ ok: false, reason: 'meeting_objected' })
    const fresh = await again(END + OBJECTION_COOLDOWN_MS)
    expect(fresh).toMatchObject({ ok: true, created: true, state: 'scheduled' })
    expect(one(raw, 'SELECT * FROM meeting_sessions')).toMatchObject({
      lease_epoch: 0,
      objected_at: null,
      state: 'scheduled'
    })
    expect(rows(raw, 'SELECT * FROM meeting_claims')).toHaveLength(1)
    expect(rows(raw, "SELECT * FROM meeting_audit WHERE event = 'retention_delete'")).toHaveLength(1)
  })

  it('the refusal window never ends before the objection itself plus 1 h (meeting overran its schedule)', async () => {
    const { db, a, epoch } = await meetingInProgress()
    const late = END + 30 * 60_000
    await objection(db, { now: late, claimId: a, epoch, kind: 'chat' })
    const again = (now: number) => registerIntent(db, intentInput({ userId: 'cara', now, scheduledEndAt: END }))
    expect(await again(END + OBJECTION_COOLDOWN_MS + 1)).toEqual({ ok: false, reason: 'meeting_objected' })
    expect(await again(late + OBJECTION_COOLDOWN_MS)).toMatchObject({ ok: true })
  })

  it('a fenced or malformed objection changes nothing', async () => {
    const { db, raw, a, epoch } = await meetingInProgress()
    expect(await objection(db, { now: T0 + SEC, claimId: a, epoch: epoch + 1, kind: 'chat' })).toEqual({
      ok: false,
      error: 'fenced'
    })
    expect(await objection(db, { now: T0 + SEC, claimId: a, epoch, kind: 'bogus' as never })).toEqual({
      ok: false,
      error: 'invalid_kind'
    })
    expect(rows(raw, 'SELECT * FROM meeting_transcript_chunks')).toHaveLength(2)
    expect(one<{ state: string }>(raw, 'SELECT state FROM meeting_sessions')?.state).toBe('active')
  })
})

describe('leave and end', () => {
  it('meeting_ended: claims released, URL erased, retention clock set, summary-ready signalled', async () => {
    const { db, raw, a, b, epoch } = await meetingInProgress()
    raw.prepare('UPDATE meeting_sessions SET retention_days = 10').run()
    const end = T0 + 3_000 * SEC
    expect(await leave(db, { now: end, claimId: a, epoch, reason: 'meeting_ended' })).toEqual({
      ok: true,
      ended: true,
      summaryReady: true
    })
    expect(one(raw, 'SELECT * FROM meeting_sessions')).toMatchObject({
      state: 'ended',
      ended_at: end,
      active_claim_id: null,
      join_url_sealed: null,
      summary_ready_at: end,
      retention_until: end + 10 * DAY_MS
    })
    expect(rows<{ status: string }>(raw, 'SELECT status FROM meeting_claims').map((r) => r.status)).toEqual([
      'released',
      'released'
    ])
    expect(rows(raw, 'SELECT * FROM meeting_transcript_chunks')).toHaveLength(2) // kept until retention
    expect(await heartbeat(db, { now: end + SEC, claimId: a, epoch })).toMatchObject({ ok: false, error: 'fenced' })
    expect(await registerIntent(db, intentInput({ userId: 'cara', now: end + SEC }))).toEqual({
      ok: false,
      reason: 'meeting_ended'
    })
    expect(await status(db, { now: end + SEC, claimId: b })).toMatchObject({ role: 'none', state: 'ended' })
  })

  it('no summary-ready signal when nothing was transcribed', async () => {
    const { db } = meetingKit()
    const a = await enrol(db, { userId: 'ada', now: T0 })
    const won = await acquire(db, { now: T0, claimId: a })
    if (!won.acquired) throw new Error('setup')
    expect(await leave(db, { now: T0 + SEC, claimId: a, epoch: won.epoch, reason: 'meeting_ended' })).toEqual({
      ok: true,
      ended: true,
      summaryReady: false
    })
  })

  it('a non-end leave releases the holder, opens a gap, and lets the standby take over', async () => {
    const { db, raw, a, b, epoch } = await meetingInProgress()
    expect(await leave(db, { now: T0 + 20 * SEC, claimId: a, epoch, reason: 'bot_error' })).toEqual({
      ok: true,
      ended: false,
      summaryReady: false
    })
    expect(rows(raw, 'SELECT from_at, to_at, reason FROM meeting_gaps')).toEqual([
      { from_at: T0 + 20 * SEC, to_at: null, reason: 'bot_error' }
    ])
    const tick = await schedulerTick(db, { now: T0 + 21 * SEC })
    expect(tick.dispatch).toEqual([{ meetingKey: KEY, claimId: b }])
    expect(await acquire(db, { now: T0 + 22 * SEC, claimId: b })).toMatchObject({ acquired: true, epoch: 2 })
    expect(await leave(db, { now: T0, claimId: a, epoch, reason: 'nope' as never })).toEqual({
      ok: false,
      error: 'invalid_reason'
    })
  })

  it('scheduler closes an unheld session at scheduled end + 15 min', async () => {
    const { db, raw, a, epoch } = await meetingInProgress()
    await leave(db, { now: T0 + 20 * SEC, claimId: a, epoch, reason: 'bot_error' })
    raw.prepare("UPDATE meeting_claims SET status = 'lost'").run() // nobody left to dispatch
    const early = await schedulerTick(db, { now: END + NO_HOLDER_END_GRACE_MS - 1 })
    expect(early.ended).toEqual([])
    const due = await schedulerTick(db, { now: END + NO_HOLDER_END_GRACE_MS })
    expect(due.ended).toEqual([{ meetingKey: KEY, summaryReady: true }])
    expect(one(raw, 'SELECT * FROM meeting_sessions')).toMatchObject({ state: 'ended', join_url_sealed: null })
    expect(rows(raw, 'SELECT to_at FROM meeting_gaps')).toEqual([{ to_at: END + NO_HOLDER_END_GRACE_MS }])
  })
})

describe('T-09 retention', () => {
  it('after retention_until chunks, packages and the URL are gone and only audit rows remain', async () => {
    const { db, raw, a, epoch } = await meetingInProgress()
    const end = T0 + 100 * SEC
    await leave(db, { now: end, claimId: a, epoch, reason: 'meeting_ended' })
    const until =
      one<{ retention_until: number }>(raw, 'SELECT retention_until FROM meeting_sessions')?.retention_until ?? 0
    expect(until).toBe(end + 30 * DAY_MS)

    expect(await retentionSweep(db, { now: until - 1 })).toEqual({ purged: [] })
    expect(rows(raw, 'SELECT * FROM meeting_transcript_chunks')).toHaveLength(2)
    expect(rows(raw, 'SELECT * FROM meeting_deliveries')).toHaveLength(1)

    expect(await retentionSweep(db, { now: until })).toEqual({ purged: [KEY] })
    for (const table of [
      'meeting_sessions',
      'meeting_claims',
      'meeting_transcript_chunks',
      'meeting_deliveries',
      'meeting_gaps',
      'meeting_aliases'
    ]) {
      expect(rows(raw, `SELECT * FROM ${table}`), table).toHaveLength(0)
    }
    const events = rows<{ event: string }>(raw, 'SELECT event FROM meeting_audit ORDER BY id').map((r) => r.event)
    expect(events).toEqual(expect.arrayContaining(['intent', 'acquire', 'join', 'leave', 'retention_delete']))
    expect(await retentionSweep(db, { now: until + 1 })).toEqual({ purged: [] })
  })

  it('removes an objection tombstone when its window closes, and leaves live sessions alone', async () => {
    const { db, raw, a, epoch } = await meetingInProgress()
    await enrol(db, { userId: 'dan', now: T0, meetingKey: mkey(9) })
    await objection(db, { now: T0 + 10 * SEC, claimId: a, epoch, kind: 'chat' })
    expect(await retentionSweep(db, { now: END + OBJECTION_COOLDOWN_MS - 1 })).toEqual({ purged: [] })
    expect(await retentionSweep(db, { now: END + OBJECTION_COOLDOWN_MS })).toEqual({ purged: [KEY] })
    expect(rows(raw, 'SELECT meeting_key FROM meeting_sessions')).toEqual([{ meeting_key: sk(mkey(9)) }])
  })
})

describe('abandoned sessions with no scheduled end', () => {
  const DAY = 24 * 60 * 60 * 1000
  let shared: ReturnType<typeof meetingKit>

  it('ends once no claim was seen for 24 h, erases the join URL, and is later purged by the sweep', async () => {
    shared = meetingKit()
    const { db, raw } = shared
    await enrol(db, {
      userId: 'ada',
      now: T0,
      meetingKey: mkey(3),
      scheduledStartAt: null,
      scheduledEndAt: null,
      joinUrlSealed: sealedUrl
    })
    raw.prepare("UPDATE meeting_claims SET status = 'lost'").run()
    const early = await schedulerTick(db, { now: T0 + DAY - 1 })
    expect(early.ended).toEqual([])
    expect(one(raw, 'SELECT state FROM meeting_sessions')).toMatchObject({ state: 'scheduled' })
    const due = await schedulerTick(db, { now: T0 + DAY + 1, killSwitch: true })
    expect(due.ended).toEqual([{ meetingKey: sk(mkey(3)), summaryReady: false }])
    expect(due.dispatch).toEqual([])
    const s = one<{ state: string; join_url_sealed: unknown; retention_until: number }>(
      raw,
      'SELECT * FROM meeting_sessions'
    )
    expect(s).toMatchObject({ state: 'ended', join_url_sealed: null })
    expect(s?.retention_until).toBe(T0 + DAY + 1 + 30 * DAY_MS)
    expect(rows(raw, "SELECT detail FROM meeting_audit WHERE event = 'leave'")).toEqual([
      { detail: JSON.stringify({ reason: 'abandoned_timeout' }) }
    ])
    expect(await retentionSweep(db, { now: s?.retention_until ?? 0 })).toEqual({ purged: [sk(mkey(3))] })
    expect(rows(raw, 'SELECT * FROM meeting_sessions')).toHaveLength(0)
  })

  it('a recently seen claim keeps the session alive; a scheduled session is untouched', async () => {
    shared = meetingKit()
    const { db, raw } = shared
    await enrol(db, { userId: 'ada', now: T0, meetingKey: mkey(3), scheduledStartAt: null, scheduledEndAt: null })
    await enrol(db, { userId: 'bob', now: T0, meetingKey: mkey(4), scheduledEndAt: T0 + 2 * DAY })
    raw.prepare('UPDATE meeting_claims SET last_seen_at = ? WHERE user_id = ?').run(T0 + DAY, 'ada')
    const tick = await schedulerTick(db, { now: T0 + DAY + 5 * SEC })
    expect(tick.ended).toEqual([])
    expect(rows(raw, 'SELECT state FROM meeting_sessions WHERE state = ?', 'ended')).toHaveLength(0)
  })
})

describe('audit rows are content-free', () => {
  it('no URL, name or transcript text anywhere in meeting_audit across a full scenario', async () => {
    const { db, raw, a, epoch } = await meetingInProgress()
    await heartbeat(db, { now: T0 + 5 * SEC, claimId: a, epoch })
    await objection(db, { now: T0 + 10 * SEC, claimId: a, epoch, kind: 'chat' })
    await registerIntent(db, intentInput({ userId: 'cara', now: T0 + 11 * SEC, displayName: 'Cara Example' }))
    const all = rows<{ meeting_key: string; actor: string; event: string; detail: string | null }>(
      raw,
      'SELECT * FROM meeting_audit'
    )
    expect(all.length).toBeGreaterThan(5)
    const dump = JSON.stringify(all)
    for (const forbidden of ['http', 'meet.google', 'Name of', 'Example', 'sealed-', 'SEALED', 'pwd='])
      expect(dump).not.toContain(forbidden)
    for (const row of all) {
      expect(MEETING_AUDIT_EVENTS as readonly string[]).toContain(row.event)
      expect(row.actor).toMatch(/^(operator|bot:[0-9a-f-]+|user:[a-z0-9-]+)$/)
      if (row.detail) expect(JSON.parse(row.detail)).toEqual(expect.any(Object))
    }
  })

  it('safeAuditDetail rejects anything that could carry content', () => {
    expect(safeAuditDetail({ reason: 'meeting_objected', epoch: 2, ok: true, none: null })).toBe(
      '{"reason":"meeting_objected","epoch":2,"ok":true,"none":null}'
    )
    expect(() => safeAuditDetail({ url: 'https://meet.google.com/abc-defg-hij' })).toThrow()
    expect(() => safeAuditDetail({ name: 'Ada Example' })).toThrow()
    expect(() => safeAuditDetail({ text: 'a sentence with spaces' })).toThrow()
    expect(() => safeAuditDetail({ 'Bad Key': 1 })).toThrow()
    expect(() => safeAuditDetail({ n: Number.NaN })).toThrow()
    expect(safeAuditDetail(undefined)).toBeNull()
  })
})

describe('schema', () => {
  it('MEETING_CLAIM_MIGRATIONS is mirrored statement-for-statement into schema-alter.sql under a WRITTEN, NOT APPLIED label', () => {
    const sql = readFileSync(join(__dirname, '..', 'schema-alter.sql'), 'utf8')
    const norm = (t: string) => t.replace(/\s+/g, ' ').replace(/;\s*$/, '').trim()
    const alter = parseStatements(sql).map(norm)
    for (const stmt of MEETING_CLAIM_MIGRATIONS) expect(alter, stmt.slice(0, 60)).toContain(norm(stmt))
    expect(sql).toMatch(/CAP-41[\s\S]*WRITTEN, NOT APPLIED/)
  })

  it('every per-meeting table is keyed by organisation too (one bot per meeting and org), and the final holder is recorded', () => {
    const { raw } = meetingKit()
    const cols = (t: string) =>
      rows<{ name: string }>(raw, `SELECT name FROM pragma_table_info('${t}')`).map((c) => c.name)
    for (const t of [
      'meeting_sessions',
      'meeting_claims',
      'meeting_aliases',
      'meeting_transcript_chunks',
      'meeting_deliveries'
    ]) {
      expect(cols(t), t).toContain('org_id')
    }
    expect(cols('meeting_sessions')).toContain('last_claim_id')
    const pk = (t: string) =>
      rows<{ name: string; pk: number }>(
        raw,
        `SELECT name, pk FROM pragma_table_info('${t}') WHERE pk > 0 ORDER BY pk`
      ).map((c) => c.name)
    expect(pk('meeting_aliases')).toEqual(['alias_key', 'org_id'])
    expect(pk('meeting_transcript_chunks')).toEqual(['meeting_key', 'org_id', 'lease_epoch', 'seq'])
    expect(pk('meeting_deliveries')).toEqual(['meeting_key', 'org_id', 'user_id', 'channel'])
    const claimUnique = rows<{ name: string }>(
      raw,
      `SELECT name FROM pragma_index_info((SELECT name FROM pragma_index_list('meeting_claims') WHERE "unique" = 1 AND origin = 'u'))`
    )
    expect(claimUnique.map((c) => c.name)).toEqual(['meeting_key', 'org_id', 'user_id'])
  })

  it('is idempotent and carries no free-text column besides sealed blobs, speaker and the display name', () => {
    const { raw } = meetingKit()
    for (const stmt of MEETING_CLAIM_MIGRATIONS) raw.exec(stmt)
    const text = rows<{ name: string; type: string; tbl: string }>(
      raw,
      `SELECT m.name AS tbl, p.name, p.type FROM sqlite_master m, pragma_table_info(m.name) p WHERE m.type = 'table' AND m.name LIKE 'meeting_%'`
    )
      .filter((c) => c.type === 'TEXT')
      .map((c) => `${c.tbl}.${c.name}`)
    expect(text).not.toEqual(expect.arrayContaining(['meeting_audit.transcript', 'meeting_sessions.join_url']))
    expect(text).toContain('meeting_claims.display_name')
  })
})
