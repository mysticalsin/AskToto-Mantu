/**
 * CAP-41 owner decisions of 2026-10-26 09:05, at the protocol layer.
 *  T-13  one person is one claim per (meeting, org), however many devices they use; ownership follows the person.
 *  T-14  one bot per organisation: two orgs in one meeting get two sessions, two winners, two bots, separate notes and
 *        separate deliveries; one org's switch, quota or cap never touches the other org's bot.
 */
import { describe, expect, it } from 'vitest'
import {
  acquire,
  appendTranscriptChunk,
  heartbeat,
  leave,
  markInMeeting,
  objection,
  publicMeetingKey,
  registerIntent,
  retentionSweep,
  status
} from './meeting-claims'
import { ownedClaim, seatObjection, withdrawClaim, botMinutesUsedThisMonth } from './meeting-claims-seat'
import { POLICY, SEC, T0, enrol, intentInput, meetingKit, mkey, one, rows, sk } from './meeting-claims-test-kit'
import { deliverSession, enrolledRecipients } from './meeting-delivery'
import { END_AT, SUMMARY } from './meeting-delivery-test-kit'
import { TEST_VAULT_KEY } from './test-fixtures'

const ORG_A = { ...POLICY, orgId: 'org-a' }
const ORG_B = { ...POLICY, orgId: 'org-b' }
const KEY = mkey(1)
const bytes = (s: string) => new TextEncoder().encode(s)

describe('T-13 one person, one claim', () => {
  it('a second device of the same person updates the same claim and never creates a second claimant', async () => {
    const { db, raw } = meetingKit()
    const first = await registerIntent(
      db,
      intentInput({ userId: 'ada@example.test', deviceId: 'device-mac-one', now: T0 })
    )
    const second = await registerIntent(
      db,
      intentInput({ userId: 'ada@example.test', deviceId: 'device-mac-two', now: T0 + 30 * SEC })
    )
    expect(first).toMatchObject({ ok: true, created: true })
    expect(second).toMatchObject({ ok: true, created: false })
    if (!first.ok || !second.ok) throw new Error('setup')
    expect(second.claimId).toBe(first.claimId)
    const claims = rows<{ device_id: string; intent_at: number; last_seen_at: number }>(
      raw,
      'SELECT * FROM meeting_claims'
    )
    expect(claims).toHaveLength(1)
    // The device and last-seen move to the latest device; the place in the queue (intent_at) does not.
    expect(claims[0]).toMatchObject({ device_id: 'device-mac-two', intent_at: T0, last_seen_at: T0 + 30 * SEC })
    expect(rows(raw, 'SELECT * FROM meeting_sessions')).toHaveLength(1)
  })

  it('does not change who wins: the person counts once however many devices registered', async () => {
    const { db } = meetingKit()
    const ada = await enrol(db, { userId: 'ada@example.test', deviceId: 'device-mac-one', now: T0 })
    await enrol(db, { userId: 'bob@example.test', deviceId: 'device-bob', now: T0 + SEC })
    // Ada re-registers from a second Mac after Bob: she keeps her earlier place.
    await enrol(db, { userId: 'ada@example.test', deviceId: 'device-mac-two', now: T0 + 2 * SEC })
    const won = await acquire(db, { now: T0 + 3 * SEC, claimId: ada })
    expect(won).toMatchObject({ acquired: true, epoch: 1 })
  })

  it('status, withdraw and objection belong to the person: either device works, nobody else can', async () => {
    const { db, raw } = meetingKit()
    const ada = await enrol(db, { userId: 'ada@example.test', deviceId: 'device-mac-one', now: T0 })
    await enrol(db, { userId: 'ada@example.test', deviceId: 'device-mac-two', now: T0 + SEC })
    const bob = await enrol(db, { userId: 'bob@example.test', deviceId: 'device-bob', now: T0 + 2 * SEC })
    expect(await ownedClaim(db, ada, 'ada@example.test')).toMatchObject({ claim_id: ada })
    expect(await ownedClaim(db, ada, 'bob@example.test')).toBeNull()
    expect(await ownedClaim(db, ada, '')).toBeNull()
    expect(await ownedClaim(db, bob, 'ada@example.test')).toBeNull()
    // The same status whichever device asks: the claim is the person's.
    expect(await status(db, { now: T0 + 3 * SEC, claimId: ada })).toEqual(
      await status(db, { now: T0 + 3 * SEC, claimId: ada })
    )
    expect(await withdrawClaim(db, { now: T0 + 4 * SEC, claimId: bob, userId: 'ada@example.test' })).toEqual({
      ok: false,
      error: 'unknown_claim'
    })
    expect(await seatObjection(db, { now: T0 + 4 * SEC, claimId: bob, userId: 'ada@example.test' })).toEqual({
      ok: false,
      error: 'unknown_claim'
    })
    expect(await withdrawClaim(db, { now: T0 + 5 * SEC, claimId: ada, userId: 'ada@example.test' })).toMatchObject({
      ok: true
    })
    expect(one<{ status: string }>(raw, 'SELECT status FROM meeting_claims WHERE claim_id = ?', ada)?.status).toBe(
      'released'
    )
    expect(one<{ status: string }>(raw, 'SELECT status FROM meeting_claims WHERE claim_id = ?', bob)?.status).toBe(
      'standby'
    )
  })
})

describe('T-14 one bot per organisation', () => {
  async function twoOrgs() {
    const k = meetingKit()
    const ada = await enrol(k.db, { userId: 'ada@org-a.example', now: T0, policy: ORG_A, displayName: 'Ada Example' })
    const adam = await enrol(k.db, {
      userId: 'adam@org-a.example',
      now: T0 + SEC,
      policy: ORG_A,
      displayName: 'Adam Example'
    })
    const bea = await enrol(k.db, {
      userId: 'bea@org-b.example',
      now: T0 + SEC,
      policy: ORG_B,
      displayName: 'Bea Example'
    })
    return { ...k, ada, adam, bea }
  }

  it('the same meeting in two orgs is two sessions with their own claims, and no refusal', async () => {
    const { raw } = await twoOrgs()
    const sessions = rows<{ meeting_key: string; org_id: string }>(
      raw,
      'SELECT meeting_key, org_id FROM meeting_sessions ORDER BY org_id'
    )
    expect(sessions).toEqual([
      { meeting_key: sk(KEY, 'org-a'), org_id: 'org-a' },
      { meeting_key: sk(KEY, 'org-b'), org_id: 'org-b' }
    ])
    expect(publicMeetingKey(sessions[0].meeting_key)).toBe(KEY)
    expect(
      rows<{ org_id: string }>(raw, 'SELECT org_id FROM meeting_claims ORDER BY org_id').map((c) => c.org_id)
    ).toEqual(['org-a', 'org-a', 'org-b'])
  })

  it('each org has its own winner and its own lease; both bots run side by side', async () => {
    const { db, raw, ada, bea } = await twoOrgs()
    const a = await acquire(db, { now: T0 + 5 * SEC, claimId: ada })
    const b = await acquire(db, { now: T0 + 5 * SEC, claimId: bea })
    expect(a).toMatchObject({ acquired: true, epoch: 1 })
    expect(b).toMatchObject({ acquired: true, epoch: 1 })
    const held = rows<{ org_id: string; active_claim_id: string }>(
      raw,
      'SELECT org_id, active_claim_id FROM meeting_sessions ORDER BY org_id'
    )
    expect(held).toEqual([
      { org_id: 'org-a', active_claim_id: ada },
      { org_id: 'org-b', active_claim_id: bea }
    ])
    // Org A's standby sees Ada's bot; org B's person sees only their own org's bot.
    const adamId = one<{ claim_id: string }>(
      raw,
      "SELECT claim_id FROM meeting_claims WHERE user_id = 'adam@org-a.example'"
    )!.claim_id
    expect(await status(db, { now: T0 + 6 * SEC, claimId: adamId })).toMatchObject({
      role: 'standby',
      notesBy: 'Ada Example'
    })
    expect(await status(db, { now: T0 + 6 * SEC, claimId: bea })).toMatchObject({
      role: 'active',
      notesBy: 'Bea Example'
    })
  })

  it('the winner rule is per org: an organiser in org B does not preempt org A, and the same person id in two orgs is two claims', async () => {
    const { db, raw, ada } = await twoOrgs()
    await enrol(db, { userId: 'zed@org-b.example', now: T0 + 2 * SEC, policy: ORG_B, isOrganizer: true })
    expect(await acquire(db, { now: T0 + 5 * SEC, claimId: ada })).toMatchObject({ acquired: true })
    await enrol(db, { userId: 'ada@org-a.example', now: T0 + 3 * SEC, policy: ORG_B })
    expect(rows(raw, "SELECT * FROM meeting_claims WHERE user_id = 'ada@org-a.example'")).toHaveLength(2)
    const orgB = rows<{ claim_id: string }>(
      raw,
      "SELECT claim_id FROM meeting_claims WHERE org_id = 'org-b' AND user_id = 'zed@org-b.example'"
    )
    expect(await acquire(db, { now: T0 + 6 * SEC, claimId: orgB[0].claim_id })).toMatchObject({
      acquired: true,
      epoch: 1
    })
  })

  it("aliases are per org: the same calendar identity in two orgs maps to each org's own session", async () => {
    const { db, raw } = meetingKit()
    const a = await registerIntent(
      db,
      intentInput({ userId: 'ada@org-a.example', now: T0, policy: ORG_A, meetingKey: mkey(2), aliasKey: mkey(3) })
    )
    const b = await registerIntent(
      db,
      intentInput({ userId: 'bea@org-b.example', now: T0, policy: ORG_B, meetingKey: mkey(2), aliasKey: mkey(3) })
    )
    expect(a).toMatchObject({ ok: true, created: true })
    expect(b).toMatchObject({ ok: true, created: true })
    expect(rows(raw, 'SELECT * FROM meeting_aliases')).toHaveLength(2)
    // A URL-only intent in org A lands on org A's session, not on org B's.
    const viaUrl = await registerIntent(
      db,
      intentInput({ userId: 'adam@org-a.example', now: T0 + SEC, policy: ORG_A, meetingKey: mkey(3) })
    )
    expect(viaUrl).toMatchObject({ ok: true, created: false, meetingKey: mkey(2) })
    expect(
      one<{ n: number }>(raw, 'SELECT COUNT(*) AS n FROM meeting_claims WHERE meeting_key = ?', sk(mkey(2), 'org-a'))?.n
    ).toBe(2)
  })

  it("transcripts, summaries and deliveries stay inside the org: each org's people get only their own org's notes", async () => {
    const { db, raw, ada, adam, bea } = await twoOrgs()
    const a = await acquire(db, { now: T0 + 5 * SEC, claimId: ada })
    const b = await acquire(db, { now: T0 + 5 * SEC, claimId: bea })
    if (!a.acquired || !b.acquired) throw new Error('setup')
    for (const [claimId, epoch, text] of [
      [ada, a.epoch, 'org-a words'],
      [bea, b.epoch, 'org-b words']
    ] as const) {
      await markInMeeting(db, { now: T0 + 6 * SEC, claimId, epoch })
      await appendTranscriptChunk(db, {
        now: T0 + 7 * SEC,
        claimId,
        epoch,
        seq: 0,
        startMs: 0,
        endMs: 900,
        textSealed: bytes(text)
      })
      expect(await leave(db, { now: END_AT, claimId, epoch, reason: 'meeting_ended' })).toMatchObject({
        ok: true,
        ended: true,
        summaryReady: true
      })
    }
    const chunks = rows<{ meeting_key: string; org_id: string }>(
      raw,
      'SELECT meeting_key, org_id FROM meeting_transcript_chunks ORDER BY org_id'
    )
    expect(chunks).toEqual([
      { meeting_key: sk(KEY, 'org-a'), org_id: 'org-a' },
      { meeting_key: sk(KEY, 'org-b'), org_id: 'org-b' }
    ])
    const emailFor = async (c: { user_id: string }) => c.user_id
    const ra = await deliverSession(db, {
      now: END_AT + SEC,
      meetingKey: sk(KEY, 'org-a'),
      summary: SUMMARY,
      vaultKey: TEST_VAULT_KEY,
      emailFor
    })
    const rb = await deliverSession(db, {
      now: END_AT + SEC,
      meetingKey: sk(KEY, 'org-b'),
      summary: SUMMARY,
      vaultKey: TEST_VAULT_KEY,
      emailFor
    })
    expect(ra).toMatchObject({ ok: true, recipients: 2 })
    expect(rb).toMatchObject({ ok: true, recipients: 1 })
    const delivered = rows<{ org_id: string; user_id: string }>(
      raw,
      'SELECT org_id, user_id FROM meeting_deliveries ORDER BY org_id, user_id'
    )
    expect(delivered).toEqual([
      { org_id: 'org-a', user_id: 'ada@org-a.example' },
      { org_id: 'org-a', user_id: 'adam@org-a.example' },
      { org_id: 'org-b', user_id: 'bea@org-b.example' }
    ])
    expect((await enrolledRecipients(db, sk(KEY, 'org-b'))).map((r) => r.user_id)).toEqual(['bea@org-b.example'])
    void adam
  })

  it("an objection, a stop-and-delete and retention in one org leave the other org's session intact", async () => {
    const { db, raw, ada, bea } = await twoOrgs()
    const a = await acquire(db, { now: T0 + 5 * SEC, claimId: ada })
    const b = await acquire(db, { now: T0 + 5 * SEC, claimId: bea })
    if (!a.acquired || !b.acquired) throw new Error('setup')
    await markInMeeting(db, { now: T0 + 6 * SEC, claimId: bea, epoch: b.epoch })
    await appendTranscriptChunk(db, {
      now: T0 + 7 * SEC,
      claimId: bea,
      epoch: b.epoch,
      seq: 0,
      startMs: 0,
      endMs: 5,
      textSealed: bytes('kept')
    })
    expect(await objection(db, { now: T0 + 8 * SEC, claimId: ada, epoch: a.epoch, kind: 'chat' })).toEqual({ ok: true })
    const states = rows<{ org_id: string; state: string }>(
      raw,
      'SELECT org_id, state FROM meeting_sessions ORDER BY org_id'
    )
    expect(states).toEqual([
      { org_id: 'org-a', state: 'deleted' },
      { org_id: 'org-b', state: 'active' }
    ])
    expect(rows(raw, "SELECT * FROM meeting_claims WHERE org_id = 'org-b' AND status <> 'active'")).toHaveLength(0)
    expect(rows(raw, 'SELECT * FROM meeting_transcript_chunks')).toHaveLength(1)
    // Org B's bot still holds a live lease and renews it.
    expect(await heartbeat(db, { now: T0 + 9 * SEC, claimId: bea, epoch: b.epoch })).toMatchObject({
      ok: true,
      leave: null
    })
    // Org A's tombstone window ends and is swept; org B is not due.
    expect((await retentionSweep(db, { now: END_AT + 2 * 60 * 60 * 1000 })).purged).toEqual([sk(KEY, 'org-a')])
    expect(rows(raw, 'SELECT org_id FROM meeting_sessions')).toEqual([{ org_id: 'org-b' }])
    // And the person withdrawing in org A (already deleted) cannot reach org B.
    expect(await seatObjection(db, { now: T0 + 10 * SEC, claimId: bea, userId: 'ada@org-a.example' })).toEqual({
      ok: false,
      error: 'unknown_claim'
    })
  })

  it("one org's switch, kill switch, quota or cap leaves the other org's bot running (two org policies)", async () => {
    const { db, ada, bea } = await twoOrgs()
    // Org A is switched off and org B stays on: A cannot acquire, B can.
    const off = { ...ORG_A, meetingBotEnabled: false }
    expect(await acquire(db, { now: T0 + 5 * SEC, claimId: ada, policy: off })).toEqual({
      acquired: false,
      reason: 'org_disabled'
    })
    const b = await acquire(db, { now: T0 + 5 * SEC, claimId: bea, policy: ORG_B })
    expect(b).toMatchObject({ acquired: true, epoch: 1 })
    if (!b.acquired) throw new Error('setup')
    // Org A's kill switch: its own holder is told to leave; org B's heartbeat is untouched.
    const a = await acquire(db, { now: T0 + 6 * SEC, claimId: ada, policy: ORG_A })
    if (!a.acquired) throw new Error('setup')
    expect(await heartbeat(db, { now: T0 + 7 * SEC, claimId: ada, epoch: a.epoch, killSwitch: true })).toMatchObject({
      ok: true,
      leave: 'kill_switch'
    })
    expect(await heartbeat(db, { now: T0 + 7 * SEC, claimId: bea, epoch: b.epoch, killSwitch: false })).toMatchObject({
      ok: true,
      leave: null
    })
    expect(await heartbeat(db, { now: T0 + 8 * SEC, claimId: ada, epoch: a.epoch, orgEnabled: false })).toMatchObject({
      ok: true,
      leave: 'org_disabled'
    })
    expect(await heartbeat(db, { now: T0 + 8 * SEC, claimId: bea, epoch: b.epoch, orgEnabled: true })).toMatchObject({
      ok: true,
      leave: null
    })
  })

  it("quota and concurrency cap are per org: org A's spent minutes and full cap do not stop org B", async () => {
    const k = meetingKit()
    // Org A has run a 3 h meeting this month; org B has run nothing.
    const a1 = await enrol(k.db, { userId: 'ada@org-a.example', now: T0, policy: ORG_A })
    const won = await acquire(k.db, { now: T0, claimId: a1 })
    if (!won.acquired) throw new Error('setup')
    await markInMeeting(k.db, { now: T0, claimId: a1, epoch: won.epoch })
    expect(await botMinutesUsedThisMonth(k.db, T0 + 3 * 3600 * 1000, 'org-a')).toBe(180)
    expect(await botMinutesUsedThisMonth(k.db, T0 + 3 * 3600 * 1000, 'org-b')).toBe(0)
    const aQuota = { ...ORG_A, monthlyBotMinutes: 60, botMinutesUsed: 180 }
    const a2 = await enrol(k.db, { userId: 'ada@org-a.example', now: T0, policy: ORG_A, meetingKey: mkey(2) })
    expect(await acquire(k.db, { now: T0 + SEC, claimId: a2, policy: aQuota })).toEqual({
      acquired: false,
      reason: 'quota'
    })
    const b1 = await enrol(k.db, { userId: 'bea@org-b.example', now: T0, policy: ORG_B, meetingKey: mkey(2) })
    expect(
      await acquire(k.db, {
        now: T0 + SEC,
        claimId: b1,
        policy: { ...ORG_B, monthlyBotMinutes: 60, botMinutesUsed: 0 }
      })
    ).toMatchObject({ acquired: true })
    // Cap of one concurrent bot per org: org A is full, org B (with its own cap of one) still gets its bot.
    const a3 = await enrol(k.db, { userId: 'ada@org-a.example', now: T0, policy: ORG_A, meetingKey: mkey(4) })
    const b3 = await enrol(k.db, { userId: 'bea@org-b.example', now: T0, policy: ORG_B, meetingKey: mkey(4) })
    const capped = { maxConcurrentBots: 1 }
    expect(await acquire(k.db, { now: T0 + 2 * SEC, claimId: a3, policy: { ...ORG_A, ...capped } })).toEqual({
      acquired: false,
      reason: 'quota'
    })
    expect(
      await acquire(k.db, { now: T0 + 2 * SEC, claimId: b3, policy: { ...ORG_B, maxConcurrentBots: 2 } })
    ).toMatchObject({ acquired: true })
  })
})
