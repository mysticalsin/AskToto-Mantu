import { describe, expect, it } from 'vitest'
import { resolveIntentKeys } from '@shared/meeting-participant/meeting-key'
import {
  CLAIM_STALE_MS,
  HEARTBEAT_MS,
  LEASE_TTL_MS,
  SCHEDULER_TICK_MS,
  acquire,
  appendTranscriptChunk,
  closeGap,
  heartbeat,
  leave,
  markInMeeting,
  registerIntent,
  schedulerTick,
  sealAndAppend,
  status
} from './meeting-claims'
import { POLICY, SEC, T0, enrol, intentInput, meetingKit, mkey, one, rows, sk } from './meeting-claims-test-kit'

const KEY = mkey(1)
/** The stored session key of `KEY` in the default organisation. */
const SKEY = sk(KEY)
const bytes = (s: string) => new TextEncoder().encode(s)

describe('registerIntent', () => {
  it('creates the session with the org region and a standby claim, and refreshes without losing place', async () => {
    const { db, raw } = meetingKit()
    const r = await registerIntent(
      db,
      intentInput({ userId: 'ada', now: T0, policy: { ...POLICY, region: 'us', retentionDays: 7 } })
    )
    expect(r).toMatchObject({ ok: true, created: true, role: 'standby', state: 'scheduled', meetingKey: KEY })
    const s = one<{ region: string; org_id: string; retention_days: number; state: string }>(
      raw,
      'SELECT * FROM meeting_sessions'
    )
    expect(s).toMatchObject({ region: 'us', org_id: 'org-example', retention_days: 7, state: 'scheduled' })
    const first = one<{ claim_id: string; intent_at: number }>(raw, 'SELECT * FROM meeting_claims')
    const again = await registerIntent(db, intentInput({ userId: 'ada', now: T0 + 50 * SEC }))
    expect(again).toMatchObject({ ok: true, created: false, claimId: first?.claim_id })
    const after = one<{ intent_at: number; last_seen_at: number }>(raw, 'SELECT * FROM meeting_claims')
    expect(after).toMatchObject({ intent_at: T0, last_seen_at: T0 + 50 * SEC })
    expect(rows(raw, 'SELECT * FROM meeting_claims')).toHaveLength(1)
  })

  it('refuses with the exact reason: kill switch, org switch, opt-in, minutes quota', async () => {
    const { db } = meetingKit()
    const base = { userId: 'ada', now: T0 }
    expect(await registerIntent(db, intentInput({ ...base, killSwitch: true }))).toEqual({
      ok: false,
      reason: 'kill_switch'
    })
    expect(await registerIntent(db, intentInput({ ...base, policy: { ...POLICY, meetingBotEnabled: false } }))).toEqual(
      {
        ok: false,
        reason: 'org_disabled'
      }
    )
    expect(await registerIntent(db, intentInput({ ...base, delivery: 'none' }))).toEqual({
      ok: false,
      reason: 'not_opted_in'
    })
    expect(
      await registerIntent(
        db,
        intentInput({ ...base, policy: { ...POLICY, monthlyBotMinutes: 600, botMinutesUsed: 600 } })
      )
    ).toEqual({ ok: false, reason: 'quota', quota: 'minutes' })
    const ok = await registerIntent(
      db,
      intentInput({ ...base, policy: { ...POLICY, monthlyBotMinutes: 600, botMinutesUsed: 599 } })
    )
    expect(ok.ok).toBe(true)
  })

  it('refuses malformed input and keys', async () => {
    const { db } = meetingKit()
    expect(await registerIntent(db, intentInput({ userId: '', now: T0 }))).toEqual({
      ok: false,
      reason: 'invalid_input'
    })
    expect(
      await registerIntent(
        db,
        intentInput({ userId: 'ada', now: T0, meetingKey: 'https://meet.google.com/abc-defg-hij' })
      )
    ).toEqual({
      ok: false,
      reason: 'invalid_key'
    })
    // A second organisation is no longer refused: it gets its own session (see meeting-claims.org.test.ts, T-14).
    await enrol(db, { userId: 'ada', now: T0 })
    expect(
      await registerIntent(db, intentInput({ userId: 'bob', now: T0, policy: { ...POLICY, orgId: 'org-other' } }))
    ).toMatchObject({ ok: true, created: true, meetingKey: KEY })
  })
})

describe('T-07 winner rule', () => {
  it('two users: the earliest intent acquires, the other is standby with notesBy', async () => {
    const { db } = meetingKit()
    const a = await enrol(db, { userId: 'ada', now: T0 })
    const b = await enrol(db, { userId: 'bob', now: T0 + 5 * SEC })
    expect(await acquire(db, { now: T0 + 6 * SEC, claimId: b })).toEqual({ acquired: false, reason: 'not_top_ranked' })
    const won = await acquire(db, { now: T0 + 6 * SEC, claimId: a })
    expect(won).toMatchObject({ acquired: true, epoch: 1, leaseExpiresAt: T0 + 6 * SEC + LEASE_TTL_MS })
    expect(await status(db, { now: T0 + 7 * SEC, claimId: a })).toEqual({
      role: 'active',
      notesBy: 'Name of ada',
      state: 'active',
      gaps: 0
    })
    expect(await status(db, { now: T0 + 7 * SEC, claimId: b })).toEqual({
      role: 'standby',
      notesBy: 'Name of ada',
      state: 'active',
      gaps: 0
    })
  })

  it('the organiser wins even though the intent is later', async () => {
    const { db } = meetingKit()
    const a = await enrol(db, { userId: 'ada', now: T0 })
    const o = await enrol(db, { userId: 'zed', now: T0 + 30 * SEC, isOrganizer: true })
    expect(await acquire(db, { now: T0 + 31 * SEC, claimId: a })).toEqual({ acquired: false, reason: 'not_top_ranked' })
    expect(await acquire(db, { now: T0 + 31 * SEC, claimId: o })).toMatchObject({ acquired: true, epoch: 1 })
  })

  it('three users: organiser, then earliest, then lowest user id on an exact tie', async () => {
    const { db } = meetingKit()
    const c = await enrol(db, { userId: 'cara', now: T0 })
    const b = await enrol(db, { userId: 'bob', now: T0 })
    const d = await enrol(db, { userId: 'dan', now: T0 + SEC })
    // tie at T0: bob < cara by user id
    expect(await acquire(db, { now: T0 + 2 * SEC, claimId: c })).toEqual({ acquired: false, reason: 'not_top_ranked' })
    expect(await acquire(db, { now: T0 + 2 * SEC, claimId: d })).toEqual({ acquired: false, reason: 'not_top_ranked' })
    expect(await acquire(db, { now: T0 + 2 * SEC, claimId: b })).toMatchObject({ acquired: true })
  })

  it('a claim whose desktop and bot were not seen within the stale window is not eligible', async () => {
    const { db } = meetingKit()
    const a = await enrol(db, { userId: 'ada', now: T0 })
    const b = await enrol(db, { userId: 'bob', now: T0 + SEC })
    const later = T0 + CLAIM_STALE_MS + 5 * SEC
    await status(db, { now: later, claimId: b }) // bob's desktop is polling, ada's is gone
    expect(await acquire(db, { now: later, claimId: b })).toMatchObject({ acquired: true })
    expect(a).toBeTruthy()
  })

  it('stability: a late organiser does NOT preempt a bot that is in the meeting', async () => {
    const { db } = meetingKit()
    const a = await enrol(db, { userId: 'ada', now: T0 })
    const won = await acquire(db, { now: T0 + SEC, claimId: a })
    if (!won.acquired) throw new Error('setup')
    await markInMeeting(db, { now: T0 + 5 * SEC, claimId: a, epoch: won.epoch })
    const o = await enrol(db, { userId: 'zed', now: T0 + 20 * SEC, isOrganizer: true })
    expect(await acquire(db, { now: T0 + 21 * SEC, claimId: o })).toEqual({ acquired: false, reason: 'lease_held' })
    expect(await heartbeat(db, { now: T0 + 21 * SEC, claimId: a, epoch: won.epoch })).toMatchObject({ ok: true })
    expect(await status(db, { now: T0 + 22 * SEC, claimId: o })).toMatchObject({
      role: 'standby',
      notesBy: 'Name of ada'
    })
  })

  it('before in_meeting an organiser does preempt, and the old holder is fenced and back to standby', async () => {
    const { db, raw } = meetingKit()
    const a = await enrol(db, { userId: 'ada', now: T0 })
    const wonA = await acquire(db, { now: T0 + SEC, claimId: a })
    if (!wonA.acquired) throw new Error('setup')
    const o = await enrol(db, { userId: 'zed', now: T0 + 5 * SEC, isOrganizer: true })
    const wonO = await acquire(db, { now: T0 + 6 * SEC, claimId: o })
    expect(wonO).toMatchObject({ acquired: true, epoch: 2 })
    expect(await heartbeat(db, { now: T0 + 7 * SEC, claimId: a, epoch: wonA.epoch })).toMatchObject({
      ok: false,
      error: 'fenced'
    })
    expect(one<{ status: string }>(raw, 'SELECT status FROM meeting_claims WHERE claim_id = ?', a)?.status).toBe(
      'standby'
    )
    expect(one<{ status: string }>(raw, 'SELECT status FROM meeting_claims WHERE claim_id = ?', o)?.status).toBe(
      'active'
    )
  })

  it('acquire refusals: unknown, inactive, closed session', async () => {
    const { db, raw } = meetingKit()
    expect(await acquire(db, { now: T0, claimId: 'nope' })).toEqual({ acquired: false, reason: 'unknown_claim' })
    const a = await enrol(db, { userId: 'ada', now: T0 })
    raw.prepare("UPDATE meeting_claims SET status = 'lost'").run()
    expect(await acquire(db, { now: T0, claimId: a })).toEqual({ acquired: false, reason: 'claim_inactive' })
    raw.prepare("UPDATE meeting_claims SET status = 'standby'").run()
    raw.prepare("UPDATE meeting_sessions SET state = 'ended'").run()
    expect(await acquire(db, { now: T0, claimId: a })).toEqual({ acquired: false, reason: 'session_closed' })
  })
})

describe('concurrent acquire', () => {
  it('two interleaved acquires: exactly one wins and the epoch is 1', async () => {
    const { db, raw } = meetingKit()
    const a = await enrol(db, { userId: 'ada', now: T0 })
    const b = await enrol(db, { userId: 'bob', now: T0 })
    const results = await Promise.all([
      acquire(db, { now: T0 + SEC, claimId: b }),
      acquire(db, { now: T0 + SEC, claimId: a })
    ])
    expect(results.filter((r) => r.acquired)).toHaveLength(1)
    expect(results.find((r) => r.acquired)).toMatchObject({ epoch: 1 })
    expect(one<{ lease_epoch: number; active_claim_id: string }>(raw, 'SELECT * FROM meeting_sessions')).toMatchObject({
      lease_epoch: 1,
      active_claim_id: a
    })
  })

  it('org concurrency cap is enforced inside the same UPDATE: two sessions, one slot', async () => {
    const { db } = meetingKit()
    const policy = { meetingBotEnabled: true, maxConcurrentBots: 1 }
    const a = await enrol(db, { userId: 'ada', now: T0, meetingKey: mkey(1) })
    const b = await enrol(db, { userId: 'bob', now: T0, meetingKey: mkey(2) })
    const results = await Promise.all([
      acquire(db, { now: T0 + SEC, claimId: a, policy }),
      acquire(db, { now: T0 + SEC, claimId: b, policy })
    ])
    expect(results.filter((r) => r.acquired)).toHaveLength(1)
    expect(results.find((r) => !r.acquired)).toEqual({ acquired: false, reason: 'quota' })
  })
})

describe('T-08 protocol: kill the winner', () => {
  async function failover(tickOffset: number) {
    const { db, raw } = meetingKit()
    const a = await enrol(db, { userId: 'ada', now: T0 })
    const b = await enrol(db, { userId: 'bob', now: T0 + SEC })
    const wonA = await acquire(db, { now: T0, claimId: a })
    if (!wonA.acquired) throw new Error('setup')
    await markInMeeting(db, { now: T0 + 2 * SEC, claimId: a, epoch: wonA.epoch })
    // the holder heartbeats at +10 s and +20 s, then dies
    const lastBeat = T0 + 2 * HEARTBEAT_MS
    for (const t of [T0 + HEARTBEAT_MS, lastBeat]) {
      expect(await heartbeat(db, { now: t, claimId: a, epoch: wonA.epoch })).toMatchObject({ ok: true })
      await status(db, { now: t, claimId: b }) // the standby desktop keeps polling
    }
    let dispatchedAt = -1
    let dispatched: string | undefined
    for (let t = T0 + tickOffset; t <= lastBeat + 2 * 60 * SEC; t += SCHEDULER_TICK_MS) {
      if (t <= lastBeat) continue
      await status(db, { now: t, claimId: b })
      const tick = await schedulerTick(db, { now: t })
      if (tick.dispatch.length) {
        dispatchedAt = t
        dispatched = tick.dispatch[0].claimId
        expect(tick.failedOver).toHaveLength(1)
        expect(tick.failedOver[0]).toMatchObject({ lostClaimId: a, epoch: 1, gapFromAt: lastBeat })
        break
      }
    }
    expect(dispatched).toBe(b)
    const joinAt = dispatchedAt + 20 * SEC // bot launch-and-join budget
    const wonB = await acquire(db, { now: joinAt, claimId: b })
    if (!wonB.acquired) throw new Error('standby failed to acquire')
    expect(wonB.epoch).toBe(2)
    expect(await markInMeeting(db, { now: joinAt, claimId: b, epoch: wonB.epoch })).toMatchObject({ ok: true })
    return { db, raw, a, b, wonA, wonB, lastBeat, joinAt }
  }

  it('the standby holds the lease within 60 s of the last heartbeat, old holder fenced, gap recorded and closed', async () => {
    const { db, raw, a, b, wonA, wonB, lastBeat, joinAt } = await failover(0)
    expect(joinAt - lastBeat).toBeLessThanOrEqual(60 * SEC)
    // old holder is fenced on every write
    expect(await heartbeat(db, { now: joinAt + SEC, claimId: a, epoch: wonA.epoch })).toMatchObject({
      ok: false,
      error: 'fenced'
    })
    const chunk = { seq: 99, startMs: 0, endMs: 10, textSealed: bytes('sealed') }
    expect(await appendTranscriptChunk(db, { now: joinAt, claimId: a, epoch: wonA.epoch, ...chunk })).toEqual({
      ok: false,
      error: 'fenced'
    })
    expect(await closeGap(db, { now: joinAt, claimId: a, epoch: wonA.epoch })).toEqual({ ok: false, error: 'fenced' })
    expect(await leave(db, { now: joinAt, claimId: a, epoch: wonA.epoch, reason: 'meeting_ended' })).toEqual({
      ok: false,
      error: 'fenced'
    })
    expect(await heartbeat(db, { now: joinAt + SEC, claimId: b, epoch: wonB.epoch })).toMatchObject({ ok: true })
    expect(rows(raw, 'SELECT * FROM meeting_transcript_chunks')).toHaveLength(0)
    // gap: from the last heartbeat to the new bot's in_meeting, closed
    expect(rows(raw, 'SELECT from_at, to_at, reason FROM meeting_gaps')).toEqual([
      { from_at: lastBeat, to_at: joinAt, reason: 'failover' }
    ])
    expect(one<{ status: string }>(raw, 'SELECT status FROM meeting_claims WHERE claim_id = ?', a)?.status).toBe('lost')
    expect(await status(db, { now: joinAt + SEC, claimId: a })).toMatchObject({ role: 'none', gaps: 1 })
    expect(await status(db, { now: joinAt + SEC, claimId: b })).toMatchObject({ role: 'active', gaps: 1 })
    const events = rows<{ event: string }>(raw, 'SELECT event FROM meeting_audit ORDER BY id').map((r) => r.event)
    expect(events).toEqual(expect.arrayContaining(['acquire', 'join', 'heartbeat_lost', 'failover']))
  })

  it('holds for every tick phase relative to the last heartbeat (0-9 s offsets)', async () => {
    for (let off = 0; off < 10; off++) {
      const { joinAt, lastBeat } = await failover(off * SEC)
      expect(joinAt - lastBeat).toBeLessThanOrEqual(60 * SEC)
    }
  })

  it('closeGap closes an open gap for the current holder and is idempotent', async () => {
    const { db, raw } = meetingKit()
    const a = await enrol(db, { userId: 'ada', now: T0 })
    const won = await acquire(db, { now: T0, claimId: a })
    if (!won.acquired) throw new Error('setup')
    raw
      .prepare("INSERT INTO meeting_gaps (meeting_key, from_at, to_at, reason) VALUES (?, ?, NULL, 'failover')")
      .run(SKEY, T0 + SEC)
    expect(await closeGap(db, { now: T0 + 9 * SEC, claimId: a, epoch: won.epoch })).toEqual({ ok: true, closed: 1 })
    expect(await closeGap(db, { now: T0 + 10 * SEC, claimId: a, epoch: won.epoch })).toEqual({ ok: true, closed: 0 })
    expect(one<{ to_at: number }>(raw, 'SELECT to_at FROM meeting_gaps')?.to_at).toBe(T0 + 9 * SEC)
  })

  it('a direct takeover after expiry (no tick yet) still marks the old holder lost and records the gap', async () => {
    const { db, raw } = meetingKit()
    const a = await enrol(db, { userId: 'ada', now: T0 })
    const b = await enrol(db, { userId: 'bob', now: T0 + SEC })
    const wonA = await acquire(db, { now: T0, claimId: a })
    if (!wonA.acquired) throw new Error('setup')
    const t = T0 + LEASE_TTL_MS + SEC
    await status(db, { now: t, claimId: b })
    expect(await acquire(db, { now: t, claimId: b })).toMatchObject({ acquired: true, epoch: 2 })
    expect(one<{ status: string }>(raw, 'SELECT status FROM meeting_claims WHERE claim_id = ?', a)?.status).toBe('lost')
    expect(rows(raw, 'SELECT reason FROM meeting_gaps')).toEqual([{ reason: 'failover' }])
  })

  it('no second open gap while one is already open (holder dies twice)', async () => {
    const { db, raw } = meetingKit()
    const a = await enrol(db, { userId: 'ada', now: T0 })
    const b = await enrol(db, { userId: 'bob', now: T0 })
    await acquire(db, { now: T0, claimId: a })
    let t = T0 + LEASE_TTL_MS + SEC
    await status(db, { now: t, claimId: b })
    await schedulerTick(db, { now: t })
    await acquire(db, { now: t, claimId: b })
    t += LEASE_TTL_MS + SEC
    await schedulerTick(db, { now: t })
    expect(rows(raw, 'SELECT * FROM meeting_gaps WHERE to_at IS NULL')).toHaveLength(1)
  })
})

describe('heartbeat and transcript chunks', () => {
  async function holder() {
    const kit = meetingKit()
    const a = await enrol(kit.db, { userId: 'ada', now: T0 })
    const won = await acquire(kit.db, { now: T0, claimId: a })
    if (!won.acquired) throw new Error('setup')
    return { ...kit, a, epoch: won.epoch }
  }

  it('extends the lease; a wrong epoch is fenced', async () => {
    const { db, a, epoch } = await holder()
    expect(await heartbeat(db, { now: T0 + 10 * SEC, claimId: a, epoch })).toEqual({
      ok: true,
      leaseExpiresAt: T0 + 10 * SEC + LEASE_TTL_MS,
      leave: null
    })
    expect(await heartbeat(db, { now: T0 + 10 * SEC, claimId: a, epoch: epoch + 1 })).toEqual({
      ok: false,
      error: 'fenced',
      sessionState: 'active'
    })
  })

  it('stores sealed chunks keyed by epoch and seq, tolerates a retried upload, validates input', async () => {
    const { db, raw, a, epoch } = await holder()
    const base = { now: T0 + SEC, claimId: a, epoch, startMs: 0, endMs: 1500 }
    expect(
      await appendTranscriptChunk(db, { ...base, seq: 0, speaker: 'Ada Example', textSealed: bytes('sealed-0') })
    ).toEqual({ ok: true, duplicate: false })
    expect(await appendTranscriptChunk(db, { ...base, seq: 0, textSealed: bytes('sealed-0') })).toEqual({
      ok: true,
      duplicate: true
    })
    expect(await appendTranscriptChunk(db, { ...base, seq: 1, textSealed: bytes('sealed-1') })).toEqual({
      ok: true,
      duplicate: false
    })
    expect(rows(raw, 'SELECT lease_epoch, seq, speaker FROM meeting_transcript_chunks ORDER BY seq')).toEqual([
      { lease_epoch: 1, seq: 0, speaker: 'Ada Example' },
      { lease_epoch: 1, seq: 1, speaker: null }
    ])
    for (const bad of [
      { seq: -1 },
      { seq: 1.5 },
      { seq: 2, endMs: -1 },
      { seq: 2, textSealed: new Uint8Array(0) },
      { seq: 2, textSealed: new Uint8Array(70_000) },
      { seq: 2, speaker: 'x'.repeat(200) }
    ]) {
      expect(await appendTranscriptChunk(db, { ...base, textSealed: bytes('s'), ...bad })).toEqual({
        ok: false,
        error: 'invalid_chunk'
      })
    }
  })

  it('sealAndAppend hands the text to the sealer port only, and stores what the port returns', async () => {
    const { db, raw, a, epoch } = await holder()
    const seen: Array<{ meetingKey: string; epoch: number; seq: number }> = []
    const sealer = {
      async seal(plain: string, ctx: { meetingKey: string; epoch: number; seq: number }) {
        seen.push(ctx)
        return bytes(`SEALED(${plain.length})`)
      }
    }
    const r = await sealAndAppend(db, sealer, {
      now: T0,
      claimId: a,
      epoch,
      seq: 0,
      startMs: 0,
      endMs: 5,
      text: 'synthetic words'
    })
    expect(r).toEqual({ ok: true, duplicate: false })
    expect(seen).toEqual([{ meetingKey: SKEY, epoch, seq: 0 }])
    const stored = one<{ text_sealed: Uint8Array }>(raw, 'SELECT text_sealed FROM meeting_transcript_chunks')
    expect(new TextDecoder().decode(stored?.text_sealed)).toBe('SEALED(15)')
    expect(
      await sealAndAppend(db, sealer, { now: T0, claimId: a, epoch: 9, seq: 1, startMs: 0, endMs: 5, text: 'x' })
    ).toEqual({
      ok: false,
      error: 'fenced'
    })
    expect(seen).toHaveLength(1)
  })
})

describe('T-11 aliases (protocol side)', () => {
  it('URL and iCalUId intents land in one session; the alias is first-writer-wins', async () => {
    const { db, raw } = meetingKit()
    const withBoth = await resolveIntentKeys({
      joinUrl: 'https://meet.google.com/abc-defg-hij?authuser=1',
      iCalUId: 'uid-77@example.test'
    })
    const urlOnly = await resolveIntentKeys({ joinUrl: 'https://MEET.google.com/abc-defg-hij' })
    const other = await resolveIntentKeys({
      joinUrl: 'https://meet.google.com/zzz-yyyy-xxx',
      iCalUId: 'uid-77@example.test'
    })
    if (!withBoth.ok || !urlOnly.ok || !other.ok) throw new Error('setup')

    const a = await registerIntent(
      db,
      intentInput({ userId: 'ada', now: T0, meetingKey: withBoth.meetingKey, aliasKey: withBoth.aliasKey })
    )
    const b = await registerIntent(db, intentInput({ userId: 'bob', now: T0 + SEC, meetingKey: urlOnly.meetingKey }))
    expect(a).toMatchObject({ ok: true, meetingKey: withBoth.meetingKey })
    expect(b).toMatchObject({ ok: true, meetingKey: withBoth.meetingKey, created: false })
    expect(rows(raw, 'SELECT * FROM meeting_sessions')).toHaveLength(1)
    expect(rows(raw, 'SELECT * FROM meeting_claims')).toHaveLength(2)
    expect(rows(raw, 'SELECT * FROM meeting_aliases')).toHaveLength(1)

    // the same calendar event, now pointing at a different URL: conflict, refused, audited, nothing merged
    const c = await registerIntent(
      db,
      intentInput({ userId: 'cara', now: T0 + 2 * SEC, meetingKey: other.meetingKey, aliasKey: other.aliasKey })
    )
    expect(c).toEqual({ ok: false, reason: 'alias_conflict', fallbackKey: withBoth.meetingKey })
    expect(rows(raw, 'SELECT * FROM meeting_claims')).toHaveLength(2)
    expect(rows(raw, 'SELECT * FROM meeting_aliases')).toHaveLength(1)
    expect(rows<{ event: string }>(raw, "SELECT event FROM meeting_audit WHERE event = 'alias_conflict'")).toHaveLength(
      1
    )
  })

  it('an alias whose URL key already has its own session is refused, not merged', async () => {
    const { db, raw } = meetingKit()
    await enrol(db, { userId: 'bob', now: T0, meetingKey: mkey(5) })
    const r = await registerIntent(
      db,
      intentInput({ userId: 'ada', now: T0 + SEC, meetingKey: mkey(6), aliasKey: mkey(5) })
    )
    expect(r).toEqual({ ok: false, reason: 'alias_conflict', fallbackKey: mkey(5) })
    expect(rows(raw, 'SELECT * FROM meeting_sessions')).toHaveLength(1)
  })
})

describe('T-10 switches and quotas', () => {
  it('the kill switch refuses acquire, asks the active bot to leave on its heartbeat, and stops dispatch', async () => {
    const { db } = meetingKit()
    const a = await enrol(db, { userId: 'ada', now: T0 })
    const b = await enrol(db, { userId: 'bob', now: T0 })
    const won = await acquire(db, { now: T0, claimId: a })
    if (!won.acquired) throw new Error('setup')
    expect(await acquire(db, { now: T0, claimId: b, killSwitch: true })).toEqual({
      acquired: false,
      reason: 'kill_switch'
    })
    expect(await heartbeat(db, { now: T0 + 10 * SEC, claimId: a, epoch: won.epoch, killSwitch: true })).toMatchObject({
      ok: true,
      leave: 'kill_switch'
    })
    expect(await leave(db, { now: T0 + 11 * SEC, claimId: a, epoch: won.epoch, reason: 'kill_switch' })).toEqual({
      ok: true,
      ended: false,
      summaryReady: false
    })
    await status(db, { now: T0 + 12 * SEC, claimId: b })
    expect((await schedulerTick(db, { now: T0 + 12 * SEC, killSwitch: true })).dispatch).toEqual([])
    expect((await schedulerTick(db, { now: T0 + 12 * SEC })).dispatch).toEqual([{ meetingKey: SKEY, claimId: b }])
  })

  it('org switch off: acquire refused, heartbeat says leave', async () => {
    const { db } = meetingKit()
    const a = await enrol(db, { userId: 'ada', now: T0 })
    expect(await acquire(db, { now: T0, claimId: a, policy: { meetingBotEnabled: false } })).toEqual({
      acquired: false,
      reason: 'org_disabled'
    })
    const won = await acquire(db, { now: T0, claimId: a, policy: { meetingBotEnabled: true } })
    if (!won.acquired) throw new Error('setup')
    expect(await heartbeat(db, { now: T0 + SEC, claimId: a, epoch: won.epoch, orgEnabled: false })).toMatchObject({
      ok: true,
      leave: 'org_disabled'
    })
  })

  it('quota: monthly minutes and concurrent bots, with the exact reason', async () => {
    const { db } = meetingKit()
    const a = await enrol(db, { userId: 'ada', now: T0, meetingKey: mkey(1) })
    const b = await enrol(db, { userId: 'bob', now: T0, meetingKey: mkey(2) })
    expect(
      await acquire(db, {
        now: T0,
        claimId: a,
        policy: { meetingBotEnabled: true, monthlyBotMinutes: 60, botMinutesUsed: 60 }
      })
    ).toEqual({ acquired: false, reason: 'quota' })
    const policy = { meetingBotEnabled: true, maxConcurrentBots: 1 }
    expect(await acquire(db, { now: T0, claimId: a, policy })).toMatchObject({ acquired: true })
    expect(await acquire(db, { now: T0, claimId: b, policy })).toEqual({ acquired: false, reason: 'quota' })
    expect(await acquire(db, { now: T0, claimId: b, policy: { ...policy, maxConcurrentBots: 2 } })).toMatchObject({
      acquired: true
    })
  })
})

describe('status contract', () => {
  it('returns only role, notesBy, state and gaps; none for an unknown claim', async () => {
    const { db } = meetingKit()
    const a = await enrol(db, { userId: 'ada', now: T0, delivery: 'email' })
    const s = await status(db, { now: T0, claimId: a })
    expect(Object.keys(s).sort()).toEqual(['gaps', 'notesBy', 'role', 'state'])
    expect(JSON.stringify(s)).not.toMatch(/email|device|delivery/)
    expect(await status(db, { now: T0, claimId: 'unknown' })).toEqual({
      role: 'none',
      notesBy: null,
      state: null,
      gaps: 0
    })
  })

  it('touch:false leaves last_seen_at alone', async () => {
    const { db, raw } = meetingKit()
    const a = await enrol(db, { userId: 'ada', now: T0 })
    await status(db, { now: T0 + 50 * SEC, claimId: a, touch: false })
    expect(one<{ last_seen_at: number }>(raw, 'SELECT last_seen_at FROM meeting_claims')?.last_seen_at).toBe(T0)
  })
})
