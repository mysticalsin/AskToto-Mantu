// End to end: the bot worker against the REAL claim/lease protocol (operator/src/meeting-claims*) on a node:sqlite D1,
// one shared fake meeting, a virtual clock. T-07 two-user claim, T-08 kill the winner, T-10 kill switch, T-05 objection.
import { describe, expect, it } from 'vitest'
import { intentInput, one, rows, mkey } from '../../../operator/src/meeting-claims-test-kit'
import { publicMeetingKey, registerIntent } from '../../../operator/src/meeting-claims'
import { HEARTBEAT_MS, LEASE_TTL_MS } from '../core/types'
import { ADA, BEN, CLEO, MEET_URL_A, MEET_URL_B, buildClaimsWorld, summarizeFromStore, storedChunks } from './support/claims-world'
import type { ClaimsWorld } from './support/claims-world'
import { meetingKeyFromJoinUrl } from '../../../src/shared/meeting-participant/meeting-key'

const SECOND = 1000

interface SessionRow {
  state: string
  active_claim_id: string | null
  lease_epoch: number
  in_meeting_at: number | null
}
const sessionOf = (w: ClaimsWorld, key: string) =>
  one<SessionRow>(w.kit.raw, 'SELECT state, active_claim_id, lease_epoch, in_meeting_at FROM meeting_sessions WHERE meeting_key = ?', key)

/** Ada enrols first, Ben five seconds later from a different spelling of the same link. */
async function enrolAdaThenBen(w: ClaimsWorld, ben: { isOrganizer?: boolean } = {}) {
  const ada = await w.enrolUser({ userId: 'u-ada', name: ADA.name, url: MEET_URL_A, delivery: 'vault' })
  await w.clock.advance(5 * SECOND)
  const benE = await w.enrolUser({
    userId: 'u-ben',
    name: BEN.name,
    url: MEET_URL_B,
    delivery: 'both',
    email: 'ben@example.test',
    isOrganizer: ben.isOrganizer
  })
  return { ada, ben: benE }
}

const botName = (w: ClaimsWorld, i = 0): string | undefined =>
  w.room.botsInMeeting()[i]?.rosterSnapshot().find((p) => p.isBot)?.name

describe('T-07 e2e: two users, one bot', () => {
  it('two join-URL spellings give one key; exactly one bot joins; the other user is standby with notesBy', async () => {
    const w = buildClaimsWorld()
    w.scriptMeeting()
    const { ada, ben } = await enrolAdaThenBen(w)
    expect(ben.meetingKey).toBe(ada.meetingKey)
    expect(rows(w.kit.raw, 'SELECT meeting_key FROM meeting_sessions')).toHaveLength(1)

    await w.dispatcher.dispatchInitial(ada.meetingKey)
    w.dispatcher.startTicking()
    await w.clock.advance(60 * SECOND)

    // exactly one bot in the roster, taking notes for Ada (earliest intent)
    expect(w.room.botsInMeeting()).toHaveLength(1)
    expect(botName(w)).toBe('Métis notes for Ada Example')
    expect(w.dispatcher.bots).toHaveLength(1)
    expect(w.dispatcher.bots[0].claimId).toBe(ada.claimId)
    expect(w.dispatcher.bots[0].runner.state).toBe('recording')
    expect(w.room.providers).toHaveLength(1)

    await Promise.all(w.desktops.map((d) => d.poll()))
    expect(ada.desktop.last).toMatchObject({ role: 'active', notesBy: 'Ada Example', state: 'active', gaps: 0 })
    expect(ben.desktop.last).toMatchObject({ role: 'standby', notesBy: 'Ada Example', state: 'active', gaps: 0 })
    // the status answer carries a display name and counters, never another user's settings
    expect(Object.keys(ben.desktop.last ?? {}).sort()).toEqual(['gaps', 'notesBy', 'role', 'state'])

    // only one epoch ever wrote: the standby never recorded anything
    const chunks = await storedChunks(w.kit.db, ada.meetingKey)
    expect(chunks.length).toBeGreaterThan(0)
    expect(new Set(chunks.map((c) => c.epoch))).toEqual(new Set([1]))
    expect(w.dispatcher.dispatchLog).toHaveLength(1)
  })

  it('organiser variant: the later-enrolling organiser wins before any bot has launched', async () => {
    const w = buildClaimsWorld()
    w.scriptMeeting()
    const { ada, ben } = await enrolAdaThenBen(w, { isOrganizer: true })

    await w.dispatcher.dispatchInitial(ada.meetingKey)
    w.dispatcher.startTicking()
    await w.clock.advance(60 * SECOND)

    expect(w.room.botsInMeeting()).toHaveLength(1)
    expect(botName(w)).toBe('Métis notes for Ben Sample')
    expect(w.dispatcher.bots.map((b) => b.claimId)).toEqual([ben.claimId])
    await Promise.all(w.desktops.map((d) => d.poll()))
    expect(ben.desktop.last).toMatchObject({ role: 'active', notesBy: 'Ben Sample' })
    expect(ada.desktop.last).toMatchObject({ role: 'standby', notesBy: 'Ben Sample' })
  })

  it('stability variant: an organiser who enrols after the bot is in the meeting does not preempt it', async () => {
    const w = buildClaimsWorld()
    w.scriptMeeting()
    const ada = await w.enrolUser({ userId: 'u-ada', name: ADA.name, url: MEET_URL_A })
    await w.dispatcher.dispatchInitial(ada.meetingKey)
    w.dispatcher.startTicking()
    await w.clock.advance(30 * SECOND)
    expect(w.dispatcher.bots[0].runner.state).toBe('recording')
    expect(sessionOf(w, ada.meetingKey)?.in_meeting_at).not.toBeNull()

    // Ben is the organiser and enrols late, from the other spelling
    const ben = await w.enrolUser({ userId: 'u-ben', name: BEN.name, url: MEET_URL_B, isOrganizer: true })
    expect(ben.meetingKey).toBe(ada.meetingKey)
    await w.clock.advance(90 * SECOND)

    expect(w.dispatcher.bots).toHaveLength(1)
    expect(w.dispatcher.dispatchLog).toHaveLength(1)
    expect(w.room.providers).toHaveLength(1)
    expect(w.room.botsInMeeting()).toHaveLength(1)
    expect(sessionOf(w, ada.meetingKey)).toMatchObject({ active_claim_id: ada.claimId, lease_epoch: 1 })
    await ben.desktop.poll()
    expect(ben.desktop.last).toMatchObject({ role: 'standby', notesBy: 'Ada Example' })
    // no second epoch, no gap
    expect(rows(w.kit.raw, 'SELECT 1 FROM meeting_gaps')).toHaveLength(0)
    expect(w.dispatcher.bots[0].result).toBeNull()
  })
})

describe('T-08 e2e: kill the winner', () => {
  it('standby takes over within 60 s, the old bot is fenced, one gap, no interleaving, correct deliveries', async () => {
    const w = buildClaimsWorld()
    w.scriptMeeting(200 * SECOND)
    const { ada, ben } = await enrolAdaThenBen(w)
    w.enrolled.find((e) => e.userId === 'u-ada')!.email = undefined
    const key = ada.meetingKey

    await w.dispatcher.dispatchInitial(key)
    w.dispatcher.startTicking()
    await w.clock.advance(40 * SECOND)
    const adaBot = w.dispatcher.running(ada.claimId)!
    expect(adaBot.runner.state).toBe('recording')
    const epoch1Before = (await storedChunks(w.kit.db, key)).filter((c) => c.epoch === 1).length
    expect(epoch1Before).toBeGreaterThan(0)

    // crash: timers stop, nothing is sent, the fake session stays in the roster
    const crashAt = w.clock.now()
    adaBot.gate.freeze()

    let takeoverAt: number | null = null
    const benId = ben.claimId
    for (let i = 0; i < 120 && takeoverAt === null; i++) {
      await w.clock.advance(SECOND)
      if (w.dispatcher.running(benId)?.runner.state === 'recording') takeoverAt = w.clock.now()
    }
    expect(takeoverAt).not.toBeNull()
    expect((takeoverAt as number) - crashAt).toBeLessThanOrEqual(60 * SECOND)
    // upper bound from the design: lease TTL + one tick + a short join
    expect((takeoverAt as number) - crashAt).toBeLessThanOrEqual(LEASE_TTL_MS + 10 * SECOND + 5 * SECOND)

    // both bots are in the roster (the crashed one never left), and the new one is the lease holder
    expect(w.room.botsInMeeting()).toHaveLength(2)
    expect(sessionOf(w, key)).toMatchObject({ active_claim_id: ben.claimId, lease_epoch: 2 })
    await Promise.all(w.desktops.map((d) => d.poll()))
    expect(ben.desktop.last).toMatchObject({ role: 'active', notesBy: 'Ben Sample', gaps: 1 })

    await w.clock.advance(20 * SECOND)
    const beforeThaw = w.lease.calls.length
    const epoch1AtThaw = (await storedChunks(w.kit.db, key)).filter((c) => c.epoch === 1).length
    expect(epoch1AtThaw).toBe(epoch1Before) // the frozen bot wrote nothing while down

    // the crashed process wakes up: its late heartbeat and any late append are fenced, and it leaves
    adaBot.gate.thaw()
    await w.clock.advance(5 * SECOND)
    const late = w.lease.calls.slice(beforeThaw).filter((c) => c.claimId === ada.claimId)
    // whichever write the woken process attempts first (a queued append or the heartbeat) is refused, and it stops
    expect(late.some((c) => (c.op === 'heartbeat' || c.op === 'append') && c.result === 'fenced')).toBe(true)
    expect(late.filter((c) => c.op === 'append' || c.op === 'heartbeat').every((c) => c.result === 'fenced')).toBe(true)
    expect(adaBot.result).toMatchObject({ state: 'fenced', reason: 'fenced' })
    expect(adaBot.provider.leaveReason).toBe('fenced')
    expect(w.room.botsInMeeting()).toHaveLength(1)
    expect((await storedChunks(w.kit.db, key)).filter((c) => c.epoch === 1)).toHaveLength(epoch1Before)

    // run to the end of the meeting
    await w.clock.advance(150 * SECOND)
    const benBot = w.dispatcher.byClaim(ben.claimId)[0]
    expect(benBot.result).toMatchObject({ state: 'done', reason: 'meeting_ended' })
    expect(sessionOf(w, key)?.state).toBe('ended')
    expect(w.dispatcher.dispatchLog.map((d) => d.claimId)).toEqual([ada.claimId, ben.claimId])

    const s = await summarizeFromStore(w.kit.db, w.room, key, w.enrolled)

    // exactly one gap, closed, covering the outage
    expect(s.gaps).toHaveLength(1)
    expect(s.gaps[0].reason).toBe('failover')
    expect(s.gaps[0].fromAt).toBeLessThanOrEqual(crashAt)
    expect(s.gaps[0].fromAt).toBeGreaterThanOrEqual(crashAt - HEARTBEAT_MS)
    expect(s.gaps[0].toAt).not.toBeNull()
    expect(s.gaps[0].toAt as number).toBeGreaterThanOrEqual(crashAt)
    expect(s.gaps[0].toAt as number).toBeLessThanOrEqual(takeoverAt as number)
    expect(s.markdown.match(/Notes paused/g)).toHaveLength(1)
    expect(s.markdown).toContain('(Métis reconnected)')

    // the two epochs never interleave: all of epoch 1 ends before epoch 2 starts, and seq restarts per epoch
    const e1 = s.chunks.filter((c) => c.epoch === 1)
    const e2 = s.chunks.filter((c) => c.epoch === 2)
    expect(e1.length).toBeGreaterThan(0)
    expect(e2.length).toBeGreaterThan(0)
    expect(s.chunks.map((c) => c.epoch)).toEqual([...e1, ...e2].map((c) => c.epoch))
    expect(Math.max(...e1.map((c) => c.endMs))).toBeLessThanOrEqual(Math.min(...e2.map((c) => c.startMs)))
    expect(e1.map((c) => c.seq)).toEqual(e1.map((_, i) => i))
    expect(e2.map((c) => c.seq)).toEqual(e2.map((_, i) => i))

    // both enrolled users get packages; the third roster participant (never enrolled) gets nothing
    expect(s.roster.map((p) => p.name)).toContain(CLEO.name)
    expect(s.packages.map((p) => `${p.userId}:${p.channel}`).sort()).toEqual([
      'u-ada:vault',
      'u-ben:email',
      'u-ben:vault'
    ])
    expect(s.packages.find((p) => p.channel === 'email')?.to).toBe('ben@example.test')
    expect(JSON.stringify(s.packages)).not.toContain('cleo')
    for (const p of s.packages) expect(p.body.markdown).toContain('## Action items')

    // claims: Ada was marked lost by the failover, then released with the rest at the end
    expect(
      rows<{ user_id: string; status: string }>(w.kit.raw, 'SELECT user_id, status FROM meeting_claims ORDER BY user_id')
    ).toEqual([
      { user_id: 'u-ada', status: 'lost' },
      { user_id: 'u-ben', status: 'released' }
    ])
  })
})

describe('T-10 e2e: kill switch', () => {
  it('flipped mid-meeting: the active bot leaves on its next heartbeat and no standby is dispatched', async () => {
    const w = buildClaimsWorld()
    w.scriptMeeting()
    const { ada, ben } = await enrolAdaThenBen(w)
    const key = ada.meetingKey
    await w.dispatcher.dispatchInitial(key)
    w.dispatcher.startTicking()
    await w.clock.advance(45 * SECOND)
    const adaBot = w.dispatcher.running(ada.claimId)!
    expect(adaBot.runner.state).toBe('recording')

    const flippedAt = w.clock.now()
    w.lease.flags.killSwitch = true
    await w.clock.advance(HEARTBEAT_MS + SECOND)
    expect(adaBot.result).toMatchObject({ state: 'done', reason: 'asked_to_leave' })
    expect(adaBot.provider.leaveReason).toBe('asked_to_leave')
    expect(adaBot.provider.leftAtMs as number).toBeLessThanOrEqual(flippedAt + HEARTBEAT_MS + SECOND)
    expect(w.room.botsInMeeting()).toHaveLength(0)
    expect(sessionOf(w, key)?.active_claim_id).toBeNull()
    expect(
      one<{ detail: string }>(w.kit.raw, `SELECT detail FROM meeting_audit WHERE event = 'leave' AND actor LIKE 'bot:%'`)?.detail
    ).toContain('kill_switch')

    // many ticks later: still no standby bot, and a direct acquire is refused as disabled
    await w.clock.advance(120 * SECOND)
    expect(w.dispatcher.bots).toHaveLength(1)
    expect(w.dispatcher.dispatchLog).toHaveLength(1)
    expect(w.room.botsInMeeting()).toHaveLength(0)
    expect(await w.lease.acquire({ meetingKey: key, claimId: ben.claimId })).toEqual({ ok: false, reason: 'disabled' })
    expect(await w.dispatcher.dispatchInitial(key)).toBeNull()

    // switch off: the standby (still polling, still live) is dispatched on the next tick and closes the gap
    w.lease.flags.killSwitch = false
    await w.clock.advance(10 * SECOND + 5 * SECOND)
    expect(w.dispatcher.dispatchLog.map((d) => d.claimId)).toEqual([ada.claimId, ben.claimId])
    expect(w.dispatcher.running(ben.claimId)?.runner.state).toBe('recording')
    expect(sessionOf(w, key)).toMatchObject({ active_claim_id: ben.claimId, lease_epoch: 2 })
    expect(rows<{ to_at: number | null }>(w.kit.raw, 'SELECT to_at FROM meeting_gaps').every((g) => g.to_at !== null)).toBe(true)
  })

  it('org switch off behaves the same way', async () => {
    const w = buildClaimsWorld()
    w.scriptMeeting()
    const { ada } = await enrolAdaThenBen(w)
    await w.dispatcher.dispatchInitial(ada.meetingKey)
    w.dispatcher.startTicking()
    await w.clock.advance(45 * SECOND)
    w.lease.flags.orgEnabled = false
    await w.clock.advance(HEARTBEAT_MS + SECOND)
    expect(w.dispatcher.byClaim(ada.claimId)[0].result).toMatchObject({ state: 'done', reason: 'asked_to_leave' })
    expect(
      one<{ detail: string }>(w.kit.raw, `SELECT detail FROM meeting_audit WHERE event = 'leave' AND actor LIKE 'bot:%'`)?.detail
    ).toContain('org_disabled')
    await w.clock.advance(60 * SECOND)
    expect(w.room.botsInMeeting()).toHaveLength(0)
  })
})

describe('T-05 e2e: objection by a non-enrolled participant', () => {
  it('stops the bot, deletes the server chunks and the session, no takeover, re-intent refused', async () => {
    const w = buildClaimsWorld()
    w.scriptMeeting()
    const { ada, ben } = await enrolAdaThenBen(w)
    const key = ada.meetingKey
    await w.dispatcher.dispatchInitial(key)
    w.dispatcher.startTicking()
    await w.clock.advance(40 * SECOND)
    expect((await storedChunks(w.kit.db, key)).length).toBeGreaterThan(0)

    w.room.chat(w.clock.now() + 300, CLEO.id, 'Could you please stop recording?') // Cleo never enrolled
    await w.clock.advance(5 * SECOND)
    const adaBot = w.dispatcher.byClaim(ada.claimId)[0]
    expect(adaBot.result).toMatchObject({ state: 'objected', reason: 'participant_objected' })
    expect(adaBot.provider.leaveReason).toBe('participant_objected')

    // server side: chunks gone, session deleted, every claim revoked, audit row without content
    expect(await storedChunks(w.kit.db, key)).toEqual([])
    expect(sessionOf(w, key)?.state).toBe('deleted')
    expect(rows(w.kit.raw, 'SELECT status FROM meeting_claims WHERE status <> ?', 'revoked')).toEqual([])
    const audit = rows<{ event: string; detail: string | null }>(w.kit.raw, 'SELECT event, detail FROM meeting_audit')
    expect(audit.map((a) => a.event)).toEqual(expect.arrayContaining(['objection', 'delete']))
    const auditBlob = JSON.stringify(audit)
    for (const secret of ['stop recording', CLEO.name, ADA.name, BEN.name, 'example.test']) {
      expect(auditBlob).not.toContain(secret)
    }

    // no takeover, however long the meeting runs on
    const accepted = adaBot.runner.snapshot.acceptedFrames
    await w.clock.advance(180 * SECOND)
    expect(adaBot.runner.snapshot.acceptedFrames).toBe(accepted)
    expect(w.dispatcher.bots).toHaveLength(1)
    expect(w.dispatcher.dispatchLog).toHaveLength(1)
    expect(w.room.botsInMeeting()).toHaveLength(0)
    expect(await storedChunks(w.kit.db, key)).toEqual([])
    await ben.desktop.poll()
    expect(ben.desktop.last).toMatchObject({ role: 'none', notesBy: null, state: 'deleted' })
    expect(await w.lease.acquire({ meetingKey: key, claimId: ben.claimId })).toEqual({ ok: false, reason: 'objected' })

    // a later intent for the same meeting (either spelling) is refused
    const again = await meetingKeyFromJoinUrl(MEET_URL_B)
    expect(again.ok && again.meetingKey).toBe(publicMeetingKey(key))
    const refused = await registerIntent(
      w.kit.db,
      intentInput({ userId: 'u-dee', now: w.clock.now(), meetingKey: publicMeetingKey(key) })
    )
    expect(refused).toEqual({ ok: false, reason: 'meeting_objected' })
    expect(mkey(1)).not.toBe(publicMeetingKey(key)) // sanity: the helper key is a different synthetic key
  })
})
