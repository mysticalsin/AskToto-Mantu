import { describe, expect, it } from 'vitest'
import { BOT_ID } from '../fake/fake-meeting'
import { GUEST, GUEST2, HOST, buildWorld, scriptConversation } from '../scenarios/scenario-kit'
import { buildAnnouncement } from './announcement'
import { BotRunner } from './bot-runner'
import { HEARTBEAT_MS, LOBBY_WAIT_MS } from './types'

const TERMINAL = ['done', 'failed', 'fenced', 'objected', 'denied']

describe('BotRunner lifecycle', () => {
  it('walks queued to done through the full state sequence', async () => {
    const w = buildWorld()
    scriptConversation(w, { endAtMs: 60_000 })
    await w.clock.advance(70_000)
    const out = await w.outcome
    expect(out).toMatchObject({ state: 'done', reason: 'meeting_ended' })
    const states = w.audit.events.filter((e) => e.event === 'state').map((e) => e.detail?.to)
    expect(states).toEqual(['launching', 'joining', 'in_meeting', 'announced', 'recording', 'leaving', 'done'])
    expect(w.provider.leaveReason).toBe('meeting_ended')
    expect(w.lease.session(w.config.meetingKey).state).toBe('ended')
  })

  it('joins under the Métis notes name and announces before accepting any frame', async () => {
    const w = buildWorld({ chatLatencyMs: 800 })
    scriptConversation(w, { endAtMs: 60_000 })
    w.provider.speak(HOST.id, 0, 3_000, 300) // audio flowing while the announcement is still in flight
    await w.clock.advance(70_000)
    const out = await w.outcome
    expect(w.provider.sentChat[0].text).toBe(buildAnnouncement('en', HOST.name))
    expect(out.stats.rejectedFrames).toBeGreaterThan(0)
    expect(out.stats.announcedAtMs).toBe(w.provider.sentChat[0].atMs)
    expect((out.stats.firstAcceptedAtMs ?? 0) + 0).toBeGreaterThanOrEqual((out.stats.announcedAtMs ?? 0) - 500)
    // nothing from before the announcement was ever transcribed
    expect(w.transcriber.calls.every((c) => c.startMs >= (out.stats.announcedAtMs ?? 0) - 500)).toBe(true)
  })

  it('refuses and leaves when the adapter leaves the camera on', async () => {
    const w = buildWorld({ cameraStaysOn: true })
    scriptConversation(w)
    await w.clock.advance(30_000)
    const out = await w.outcome
    expect(out).toMatchObject({ state: 'failed', reason: 'media_not_off' })
    expect(w.provider.sentChat).toEqual([])
    expect(out.stats.acceptedFrames).toBe(0)
    expect(w.transcriber.calls).toEqual([])
    expect(w.provider.leaveReason).toBe('media_not_off')
  })

  it('refuses when the mic is left on', async () => {
    const w = buildWorld({ micStaysOn: true })
    await w.clock.advance(5_000)
    expect((await w.outcome).reason).toBe('media_not_off')
  })

  it('goes to denied when the lobby refuses', async () => {
    const w = buildWorld({ lobby: { mode: 'deny', delayMs: 3_000 } })
    await w.clock.advance(5_000)
    expect(await w.outcome).toMatchObject({ state: 'denied', reason: 'lobby_denied' })
    expect(w.provider.sentChat).toEqual([])
  })

  it('goes to denied after 10 minutes in the lobby, heartbeating the lease the whole time', async () => {
    const w = buildWorld({ lobby: { mode: 'timeout', delayMs: 0 } })
    await w.clock.advance(LOBBY_WAIT_MS - 1_000)
    expect(w.bot.state).toBe('joining')
    await w.clock.advance(2_000)
    expect(await w.outcome).toMatchObject({ state: 'denied', reason: 'lobby_timeout' })
    const beats = w.lease.calls.filter((c) => c.op === 'write').length
    expect(beats).toBeGreaterThanOrEqual(Math.floor(LOBBY_WAIT_MS / HEARTBEAT_MS) - 1)
  })

  it('waits patiently in the lobby when admitted before the limit', async () => {
    const w = buildWorld({ lobby: { mode: 'admit', delayMs: 9 * 60_000 } })
    await w.clock.advance(9 * 60_000 + 5_000)
    expect(w.bot.state).toBe('recording')
  })

  it('fails on a URL the adapter does not handle and on a refused acquire', async () => {
    const a = buildWorld({ config: { joinUrl: 'https://other.example.test/x' } })
    await a.clock.advance(1)
    expect(await a.outcome).toMatchObject({ state: 'failed', reason: 'unsupported_url' })

    const b = buildWorld()
    // another claim already holds the lease
    await b.lease.acquire({ meetingKey: b.config.meetingKey, claimId: 'other' })
    // build a second bot against the same lease
    const second = new BotRunner({
      clock: b.clock,
      scheduler: b.clock,
      lease: b.lease,
      adapter: b.provider,
      transcriber: b.transcriber,
      audit: b.audit,
      config: { ...b.config, claimId: 'claim-2' }
    })
    const p = second.run()
    await b.clock.advance(5)
    expect(await p).toMatchObject({ state: 'failed', reason: 'acquire_standby' })
  })

  it('treats an objected meeting as objected without joining', async () => {
    const w = buildWorld({
      prepare: (p) => {
        p.lease.session(p.config.meetingKey).state = 'deleted'
      }
    })
    await w.clock.advance(1)
    expect(await w.outcome).toMatchObject({ state: 'objected', reason: 'meeting_objected' })
    expect(w.provider.admittedAtMs).toBeNull()
  })

  it('flushes the last partial chunk on a normal end', async () => {
    const w = buildWorld()
    w.provider.participantJoins(0, HOST)
    w.provider.speak(HOST.id, 4_000, 12_000, 300) // 8 s: one 5 s chunk + a 3 s tail
    w.provider.endMeeting(13_000)
    await w.clock.advance(20_000)
    expect((await w.outcome).state).toBe('done')
    expect(w.lease.chunksFor(w.config.meetingKey)).toHaveLength(2)
  })
})

describe('BotRunner invariants', () => {
  it('stops within one frame of a chat objection and drops buffers', async () => {
    const w = buildWorld()
    scriptConversation(w)
    w.provider.chat(14_200, GUEST.id, 'Please STOP recording!')
    await w.clock.advance(30_000)
    const out = await w.outcome
    expect(out).toMatchObject({ state: 'objected', reason: 'participant_objected' })
    expect(out.stats.droppedSamples).toBeGreaterThan(0)
    // last accepted frame began at or before the objection; nothing after was accepted
    const frames = out.stats.acceptedFrames
    await w.clock.advance(60_000)
    expect(w.bot.snapshot.acceptedFrames).toBe(frames)
    expect(w.lease.chunksFor(w.config.meetingKey)).toEqual([])
    expect(w.lease.session(w.config.meetingKey)).toMatchObject({ state: 'deleted', objection: 'chat' })
    expect(w.provider.leaveReason).toBe('participant_objected')
  })

  it('does not treat the bot own chat as an objection', async () => {
    const w = buildWorld()
    w.provider.participantJoins(0, HOST)
    w.provider.chat(5_000, BOT_ID, 'We will stop recording if anyone objects')
    await w.clock.advance(10_000)
    expect(w.bot.state).toBe('recording')
  })

  it('stops when the host removes it', async () => {
    const w = buildWorld()
    scriptConversation(w)
    w.provider.removeBot(20_000)
    await w.clock.advance(30_000)
    expect(await w.outcome).toMatchObject({ state: 'objected', reason: 'removed_by_host' })
    expect(w.lease.session(w.config.meetingKey)).toMatchObject({ state: 'deleted', objection: 'removed_by_host' })
    expect(w.lease.chunksFor(w.config.meetingKey)).toEqual([])
  })

  it('stops, drops and leaves at once on a fenced heartbeat; its late writes never land', async () => {
    const w = buildWorld()
    scriptConversation(w)
    await w.clock.advance(12_000)
    expect(w.lease.chunksFor(w.config.meetingKey).length).toBeGreaterThan(0)
    // lease expires and another bot takes over
    w.lease.expire(w.config.meetingKey)
    const other = await w.lease.acquire({ meetingKey: w.config.meetingKey, claimId: 'claim-2' })
    expect(other).toMatchObject({ ok: true, epoch: 2 })
    const before = w.lease.chunksFor(w.config.meetingKey).length
    await w.clock.advance(15_000)
    expect(await w.outcome).toMatchObject({ state: 'fenced' })
    await w.clock.advance(40_000)
    expect(w.lease.session(w.config.meetingKey).chunks.filter((c) => c.epoch === 1).length).toBeLessThanOrEqual(
      before
    )
    expect(w.lease.session(w.config.meetingKey).chunks.every((c) => c.epoch === 1)).toBe(true)
    expect(w.provider.leaveReason).toBe('fenced')
    expect(w.lease.session(w.config.meetingKey).activeClaimId).toBe('claim-2')
  })

  it('pauses after two missed heartbeats, then re-acquires before writing again', async () => {
    const w = buildWorld()
    scriptConversation(w)
    await w.clock.advance(12_000)
    const written = w.lease.chunksFor(w.config.meetingKey).length
    w.lease.partition(w.config.claimId)
    await w.clock.advance(HEARTBEAT_MS * 2 + 1_000)
    expect(w.audit.names()).toContain('recording_paused')
    await w.clock.advance(10_000)
    expect(w.lease.chunksFor(w.config.meetingKey).length).toBe(written) // nothing written while paused
    const acceptedWhilePaused = w.bot.snapshot.acceptedFrames
    await w.clock.advance(3_000)
    expect(w.bot.snapshot.acceptedFrames).toBe(acceptedWhilePaused)

    w.lease.heal(w.config.claimId)
    await w.clock.advance(HEARTBEAT_MS + 1_000)
    expect(w.audit.names()).toContain('recording_resumed')
    expect(w.bot.currentEpoch).toBe(2)
    expect(w.bot.state).toBe('recording')
    await w.clock.advance(20_000)
    const chunks = w.lease.session(w.config.meetingKey).chunks
    expect(chunks.some((c) => c.epoch === 2)).toBe(true)
    expect(chunks.filter((c) => c.epoch === 2)[0].chunk.seq).toBe(0) // seq restarts per epoch
  })

  it('stands down when a standby took the lease during the partition', async () => {
    const w = buildWorld()
    scriptConversation(w)
    await w.clock.advance(12_000)
    w.lease.partition(w.config.claimId)
    await w.clock.advance(HEARTBEAT_MS * 2 + 1_000)
    w.lease.expire(w.config.meetingKey)
    await w.lease.acquire({ meetingKey: w.config.meetingKey, claimId: 'claim-2' })
    w.lease.heal(w.config.claimId)
    await w.clock.advance(HEARTBEAT_MS * 2)
    expect(await w.outcome).toMatchObject({ state: 'fenced' })
  })

  it('leaves on the kill switch at the next heartbeat', async () => {
    const w = buildWorld()
    scriptConversation(w)
    await w.clock.advance(15_000)
    w.lease.disabled = true
    await w.clock.advance(HEARTBEAT_MS + 1)
    expect(await w.outcome).toMatchObject({ state: 'done', reason: 'asked_to_leave' })
  })

  it('re-announces for a new participant at most once per 60 s', async () => {
    const w = buildWorld()
    w.provider.participantJoins(0, HOST)
    w.provider.participantJoins(10_000, GUEST) // too soon: deferred to 60 s after the first announcement
    w.provider.participantJoins(20_000, GUEST2) // coalesced into the same deferred notice
    w.provider.participantJoins(150_000, { id: 'p-dee', name: 'Dee Placeholder' })
    await w.clock.advance(200_000)
    const times = w.provider.sentChat.map((c) => c.atMs)
    expect(times).toHaveLength(3)
    const firstAt = times[0]
    expect(times[1]).toBeGreaterThanOrEqual(firstAt + 60_000)
    expect(times[1]).toBeLessThan(firstAt + 61_000)
    expect(times[2] - times[1]).toBeGreaterThanOrEqual(60_000)
    expect(times[2]).toBeGreaterThanOrEqual(150_000)
    expect(w.bot.snapshot.announcements).toBe(3)
  })

  it('keeps the audit trail content-free', async () => {
    const w = buildWorld()
    scriptConversation(w)
    w.provider.chat(14_200, GUEST.id, 'Pare de gravar por favor')
    await w.clock.advance(30_000)
    await w.outcome
    const blob = JSON.stringify(w.audit.events)
    for (const secret of [HOST.name, GUEST.name, 'Pare de gravar', 'meet.example.test', 'abc-defg', 'launch plan']) {
      expect(blob).not.toContain(secret)
    }
    expect(w.audit.names()).toContain('objection')
    for (const e of w.audit.events) {
      for (const v of Object.values(e.detail ?? {})) expect(['string', 'number', 'boolean']).toContain(typeof v)
    }
  })

  it('always reaches a terminal state', async () => {
    const w = buildWorld({ lobby: { mode: 'deny', delayMs: 1 } })
    await w.clock.advance(10)
    expect(TERMINAL).toContain((await w.outcome).state)
  })
})
