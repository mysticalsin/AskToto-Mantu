// End to end, second set: T-06 host removal and T-10 quota through the real claims module, and T-09 retention after a
// full bot meeting. Same world as t07-t08-e2e.test.ts (real claims on node:sqlite, shared fake meeting, virtual clock).
import { describe, expect, it } from 'vitest'
import { acquire, publicMeetingKey, registerIntent } from '../../../operator/src/meeting-claims'
import { retentionSweep } from '../../../operator/src/meeting-claims-lifecycle'
import { POLICY, intentInput, one, rows } from '../../../operator/src/meeting-claims-test-kit'
import { ADA, BEN, CLEO, MEET_URL_A, MEET_URL_B, buildClaimsWorld, storedChunks } from './support/claims-world'

const SECOND = 1000
const DAY_MS = 24 * 60 * 60 * 1000

describe('T-06 e2e: host removes the bot', () => {
  it('stops within one frame, deletes server data, no takeover, re-intent refused', async () => {
    const w = buildClaimsWorld()
    w.scriptMeeting()
    const ada = await w.enrolUser({ userId: 'u-ada', name: ADA.name, url: MEET_URL_A })
    const ben = await w.enrolUser({ userId: 'u-ben', name: BEN.name, url: MEET_URL_B })
    const key = ada.meetingKey
    await w.dispatcher.dispatchInitial(key)
    w.dispatcher.startTicking()
    await w.clock.advance(40 * SECOND)
    const bot = w.dispatcher.running(ada.claimId)!
    expect((await storedChunks(w.kit.db, key)).length).toBeGreaterThan(0)

    bot.provider.removeBot(w.clock.now() + 300)
    await w.clock.advance(5 * SECOND)
    expect(bot.result).toMatchObject({ state: 'objected', reason: 'removed_by_host' })

    expect(await storedChunks(w.kit.db, key)).toEqual([])
    expect(one<{ state: string }>(w.kit.raw, 'SELECT state FROM meeting_sessions')?.state).toBe('deleted')
    const audit = rows<{ event: string; detail: string | null }>(w.kit.raw, 'SELECT event, detail FROM meeting_audit')
    expect(audit.map((a) => a.event)).toEqual(expect.arrayContaining(['objection', 'delete']))
    const blob = JSON.stringify(audit)
    for (const secret of [ADA.name, BEN.name, CLEO.name, 'example.test']) expect(blob).not.toContain(secret)

    const accepted = bot.runner.snapshot.acceptedFrames
    await w.clock.advance(180 * SECOND)
    expect(bot.runner.snapshot.acceptedFrames).toBe(accepted)
    expect(w.dispatcher.bots).toHaveLength(1)
    expect(w.dispatcher.dispatchLog).toHaveLength(1)
    expect(w.room.botsInMeeting()).toHaveLength(0)
    expect(await w.lease.acquire({ meetingKey: key, claimId: ben.claimId })).toEqual({ ok: false, reason: 'objected' })
    expect(await registerIntent(w.kit.db, intentInput({ userId: 'u-dee', now: w.clock.now(), meetingKey: publicMeetingKey(key) }))).toEqual({
      ok: false,
      reason: 'meeting_objected'
    })
  })
})

describe('T-10 e2e: quota', () => {
  it('a spent monthly allowance refuses dispatch with the exact reason and no bot joins', async () => {
    const w = buildClaimsWorld()
    w.scriptMeeting()
    const ada = await w.enrolUser({ userId: 'u-ada', name: ADA.name, url: MEET_URL_A })
    w.lease.flags.quota = { monthlyBotMinutes: 60, botMinutesUsed: 60 }

    // the Operator's exact answer, then the bot's view of it
    expect(
      await acquire(w.kit.db, {
        now: w.clock.now(),
        claimId: ada.claimId,
        policy: { meetingBotEnabled: true, ...w.lease.flags.quota }
      })
    ).toEqual({ acquired: false, reason: 'quota' })
    expect(await w.lease.acquire({ meetingKey: ada.meetingKey, claimId: ada.claimId })).toEqual({
      ok: false,
      reason: 'disabled'
    })

    const bot = await w.dispatcher.dispatchInitial(ada.meetingKey)
    await w.clock.advance(60 * SECOND)
    expect(bot?.result).toMatchObject({ state: 'failed' })
    expect(w.room.botsInMeeting()).toHaveLength(0)
    expect(await storedChunks(w.kit.db, ada.meetingKey)).toEqual([])
    expect(one<{ lease_epoch: number }>(w.kit.raw, 'SELECT lease_epoch FROM meeting_sessions')?.lease_epoch).toBe(0)

    // allowance restored: a later attempt succeeds
    w.lease.flags.quota = undefined
    expect(await w.lease.acquire({ meetingKey: ada.meetingKey, claimId: ada.claimId })).toMatchObject({ ok: true, epoch: 1 })
  })
})

describe('T-09 e2e: retention after a full meeting', () => {
  it('chunks, packages and the join URL are gone after retention_until; audit rows remain', async () => {
    const w = buildClaimsWorld()
    w.scriptMeeting(130 * SECOND)
    const ada = await w.enrolUser({ userId: 'u-ada', name: ADA.name, url: MEET_URL_A })
    const key = ada.meetingKey
    await w.kit.db
      .prepare('UPDATE meeting_sessions SET join_url_sealed = ? WHERE meeting_key = ?')
      .bind(new TextEncoder().encode('sealed:https://meet.example.test/abc-defg-hij'), key)
      .run()
    await w.dispatcher.dispatchInitial(key)
    w.dispatcher.startTicking()
    await w.clock.advance(200 * SECOND)
    expect(w.dispatcher.bots[0].result).toMatchObject({ state: 'done', reason: 'meeting_ended' })
    expect(one<{ state: string }>(w.kit.raw, 'SELECT state FROM meeting_sessions')?.state).toBe('ended')
    expect((await storedChunks(w.kit.db, key)).length).toBeGreaterThan(0)
    await w.kit.db
      .prepare(
        "INSERT INTO meeting_deliveries (meeting_key, org_id, user_id, channel, status, package_sealed, updated_at) VALUES (?, ?, 'u-ada', 'vault', 'pending', ?, ?)"
      )
      .bind(key, POLICY.orgId, new TextEncoder().encode('sealed:package'), w.clock.now())
      .run()
    w.dispatcher.stopTicking()
    w.desktops.forEach((d) => d.stopPolling())

    const session = one<{ retention_until: number; ended_at: number; join_url_sealed: unknown }>(
      w.kit.raw,
      'SELECT retention_until, ended_at, join_url_sealed FROM meeting_sessions'
    )!
    expect(session.retention_until).toBe(session.ended_at + 30 * DAY_MS)
    expect(session.join_url_sealed).toBeNull() // the URL is erased at the end already

    expect(await retentionSweep(w.kit.db, { now: session.retention_until - 1 })).toEqual({ purged: [] })
    expect(rows(w.kit.raw, 'SELECT 1 FROM meeting_transcript_chunks').length).toBeGreaterThan(0)
    expect(await retentionSweep(w.kit.db, { now: session.retention_until })).toEqual({ purged: [key] })
    for (const t of ['meeting_sessions', 'meeting_claims', 'meeting_transcript_chunks', 'meeting_deliveries', 'meeting_gaps']) {
      expect(rows(w.kit.raw, `SELECT 1 FROM ${t}`), t).toHaveLength(0)
    }
    const events = rows<{ event: string }>(w.kit.raw, 'SELECT event FROM meeting_audit').map((r) => r.event)
    expect(events).toEqual(expect.arrayContaining(['intent', 'acquire', 'join', 'leave', 'retention_delete']))
  })
})

describe('T-07 e2e: exact tie', () => {
  it('two users enrolling at the same instant: the lowest user id gets the bot', async () => {
    const w = buildClaimsWorld()
    w.scriptMeeting()
    const zed = await w.enrolUser({ userId: 'u-zed', name: BEN.name, url: MEET_URL_A })
    const amy = await w.enrolUser({ userId: 'u-amy', name: ADA.name, url: MEET_URL_B })
    await w.dispatcher.dispatchInitial(zed.meetingKey)
    w.dispatcher.startTicking()
    await w.clock.advance(30 * SECOND)
    expect(w.dispatcher.bots.map((b) => b.claimId)).toEqual([amy.claimId])
    expect(w.room.botsInMeeting()).toHaveLength(1)
  })
})
