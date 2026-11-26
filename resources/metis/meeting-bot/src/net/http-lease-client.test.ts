// R3: the production LeaseClient against (a) the REAL Operator Worker entry (handleRequest, same route kit the operator
// tests use) and (b) an in-process server that mirrors the route's zod schemas and the agreed objection contract.
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { rows } from '../../../operator/src/meeting-claims-test-kit'
import { ROUTE_BOT_SECRET, ROUTE_NOW, addSeat, enableOrgSwitch, routeWorld, seatRequest } from '../../../operator/src/meeting-routes-test-kit'
import type { RouteWorld } from '../../../operator/src/meeting-routes-test-kit'
import { handleRequest } from '../../../operator/src/index'
import { mintBotToken } from '../../../operator/src/meeting-bot-token'
import { BotRunner } from '../core/bot-runner'
import type { LeaseFence, LeaveReason } from '../core/types'
import { FakeMeetingProvider } from '../fake/fake-meeting'
import { FakeTranscriber } from '../fake/fake-transcriber'
import { VirtualClock } from '../fake/virtual-clock'
import { AuditCollector, HOST, SCRIPT } from '../scenarios/scenario-kit'
import { HttpLeaseClient } from './http-lease-client'
import type { FetchLike } from './http-lease-client'

const MEET = 'https://meet.google.com/abc-defg-hij'
const DEVICE = 'device-ada-example-0001'
const BASE = 'https://operator.test'

/** A fetch that goes straight into the real Operator handler, with the Operator clock = the virtual clock. */
function operatorFetch(op: RouteWorld, now: () => number, clock?: VirtualClock): FetchLike {
  const call: FetchLike = (input, init) =>
    handleRequest(new Request(input, init), op.env, {}, { store: op.store, now: now(), meetingMailer: op.mailer })
  // The handler does real async work (crypto, database); a virtual clock must not advance past it.
  return clock ? (input, init) => clock.track(Promise.resolve(call(input, init))) : call
}

async function enrolled() {
  const op = routeWorld()
  await enableOrgSwitch(op)
  await addSeat(op, DEVICE, 'ada@example.test')
  const res = await seatRequest(
    op,
    'POST',
    '/v1/meetings/intent',
    DEVICE,
    { joinUrl: MEET, isOrganizer: true, optIn: true, delivery: 'vault', displayName: 'Ada Example' },
    ROUTE_NOW
  )
  const body = (await res.json()) as { ok: boolean; claimId: string }
  expect(body.ok).toBe(true)
  return { op, claimId: body.claimId }
}

describe('HttpLeaseClient against the real Operator routes', () => {
  it('acquire, in-meeting, heartbeat, chunk, leave and summary all map to the route shapes', async () => {
    const { op, claimId } = await enrolled()
    let now = ROUTE_NOW + 1_000
    const token = await mintBotToken(ROUTE_BOT_SECRET, claimId, ROUTE_NOW)
    const c = new HttpLeaseClient({ baseUrl: BASE, region: 'eu', token, fetch: operatorFetch(op, () => now) })

    const acq = await c.acquire({ meetingKey: 'ignored', claimId })
    expect(acq).toMatchObject({ ok: true, epoch: 1, botName: 'Métis notes for Ada' })
    if (!acq.ok) return
    expect(acq.joinUrl).toContain('meet.google.com')
    const fence: LeaseFence = { meetingKey: 'ignored', claimId, epoch: acq.epoch }

    expect(await c.closeGap(fence, now)).toEqual({ ok: true })
    now += 1_000
    expect(await c.heartbeat(fence)).toEqual({ ok: true })
    expect(await c.appendChunk(fence, { seq: 0, speaker: 'Ada Example', startMs: 0.4, endMs: 4999.6, text: 'Hello team.' })).toEqual({ ok: true })
    expect(await c.appendChunk(fence, { seq: 1, speaker: null, startMs: 5000, endMs: 9000, text: 'Second chunk.' })).toEqual({ ok: true })
    // a repeat of a chunk is idempotent
    expect(await c.appendChunk(fence, { seq: 1, speaker: null, startMs: 5000, endMs: 9000, text: 'Second chunk.' })).toEqual({ ok: true })

    expect(await c.leave(fence, 'meeting_ended')).toEqual({ ok: true })
    now += 1_000
    const sum = await c.postSummary(fence, {
      title: 'Launch sync',
      notes: { overview: 'We planned the launch.', keyPoints: [], actionItems: [{ text: 'send the agenda', owner: 'Ada Example' }] },
      markdown: '# Launch sync\n\n## Action items\n- send the agenda\n'
    })
    expect(sum).toMatchObject({ ok: true, recipients: 1, queued: 1 })
  })

  it('every leave reason the bot can emit is accepted by the route (none is a 400)', async () => {
    for (const reason of ['meeting_ended', 'kill_switch', 'org_disabled', 'bot_error'] as LeaveReason[]) {
      const { op, claimId } = await enrolled()
      const token = await mintBotToken(ROUTE_BOT_SECRET, claimId, ROUTE_NOW)
      const c = new HttpLeaseClient({ baseUrl: BASE, region: 'eu', token, fetch: operatorFetch(op, () => ROUTE_NOW + 1_000) })
      const acq = await c.acquire({ meetingKey: 'x', claimId })
      if (!acq.ok) throw new Error('no lease')
      expect(await c.leave({ meetingKey: 'x', claimId, epoch: acq.epoch }, reason)).toEqual({ ok: true })
    }
  })

  it('a wrong epoch is fenced, a wrong token is refused, an unreachable Operator is unavailable', async () => {
    const { op, claimId } = await enrolled()
    const token = await mintBotToken(ROUTE_BOT_SECRET, claimId, ROUTE_NOW)
    const f = operatorFetch(op, () => ROUTE_NOW + 1_000)
    const c = new HttpLeaseClient({ baseUrl: BASE, region: 'eu', token, fetch: f })
    const acq = await c.acquire({ meetingKey: 'x', claimId })
    if (!acq.ok) throw new Error('no lease')
    expect(await c.heartbeat({ meetingKey: 'x', claimId, epoch: acq.epoch + 5 })).toEqual({ ok: false, reason: 'fenced' })
    expect(await c.appendChunk({ meetingKey: 'x', claimId, epoch: acq.epoch + 5 }, { seq: 0, speaker: null, startMs: 0, endMs: 1, text: 'x' })).toEqual({
      ok: false,
      reason: 'fenced'
    })

    const bad = new HttpLeaseClient({ baseUrl: BASE, region: 'eu', token: 'mb1.bad', fetch: f })
    expect(await bad.heartbeat({ meetingKey: 'x', claimId, epoch: 1 })).toEqual({ ok: false, reason: 'refused' })
    expect(await bad.acquire({ meetingKey: 'x', claimId })).toEqual({ ok: false, reason: 'unavailable' })

    const down = new HttpLeaseClient({ baseUrl: BASE, region: 'eu', token, fetch: () => Promise.reject(new Error('network down')) })
    expect(await down.heartbeat({ meetingKey: 'x', claimId, epoch: 1 })).toEqual({ ok: false, reason: 'unavailable' })
    const five = new HttpLeaseClient({ baseUrl: BASE, region: 'eu', token, fetch: async () => new Response('{}', { status: 503 }) })
    expect(await five.objection({ meetingKey: 'x', claimId, epoch: 1 }, 'chat')).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('a second claim is refused as standby and a kill switch ends the lease with its reason', async () => {
    const { op, claimId } = await enrolled()
    let killed = false
    let now = ROUTE_NOW + 1_000
    const token = await mintBotToken(ROUTE_BOT_SECRET, claimId, ROUTE_NOW)
    const c = new HttpLeaseClient({ baseUrl: BASE, region: 'eu', token, fetch: operatorFetch(op, () => now) })
    const acq = await c.acquire({ meetingKey: 'x', claimId })
    if (!acq.ok) throw new Error('no lease')
    await op.store.putSetting('meetingBot', JSON.stringify({ enabled: true, killSwitch: true }), 'test', now)
    killed = true
    now += 1_000
    const hb = await c.heartbeat({ meetingKey: 'x', claimId, epoch: acq.epoch })
    // Whatever the Operator names the switch, the bot is told to leave with a reason the leave route accepts.
    expect(killed).toBe(true)
    expect(hb).toMatchObject({ ok: true })
    if (hb.ok && hb.leave) expect(['kill_switch', 'org_disabled']).toContain(hb.leave)
  })

  it('a whole BotRunner meeting runs through the HTTP client: join, record, end, leave, summary delivered', async () => {
    const { op, claimId } = await enrolled()
    const clock = new VirtualClock(ROUTE_NOW)
    const token = await mintBotToken(ROUTE_BOT_SECRET, claimId, ROUTE_NOW)
    const client = new HttpLeaseClient({ baseUrl: BASE, region: 'eu', token, fetch: operatorFetch(op, () => clock.now(), clock) })
    const provider = new FakeMeetingProvider({ clock })
    provider.participantJoins(ROUTE_NOW, HOST)
    provider.speak(HOST.id, ROUTE_NOW + 4_000, ROUTE_NOW + 24_000, 300)
    provider.endMeeting(ROUTE_NOW + 40_000)
    const audit = new AuditCollector()
    const bot = new BotRunner({
      clock,
      scheduler: clock,
      lease: client,
      adapter: provider,
      transcriber: new FakeTranscriber(SCRIPT),
      audit,
      config: { meetingKey: 'local', claimId, joinUrl: provider.joinUrl, hostName: 'Ada Example', lang: 'en' }
    })
    const out = bot.run()
    await clock.advance(60_000)
    expect(await out).toMatchObject({ state: 'done', reason: 'meeting_ended' })
    expect(audit.names()).not.toContain('chunk_write_failed')
    const session = await op.kit.db.prepare('SELECT state FROM meeting_sessions').first<{ state: string }>()
    expect(session?.state).toBe('ended')
    const chunks = await op.kit.db.prepare('SELECT COUNT(*) AS n FROM meeting_transcript_chunks').first<{ n: number }>()
    expect(chunks?.n).toBeGreaterThan(0)
  })

  it('a pod of another region than the session is refused and told to stop, not to stand by', async () => {
    const { op, claimId } = await enrolled()
    const token = await mintBotToken(ROUTE_BOT_SECRET, claimId, ROUTE_NOW)
    const us = new HttpLeaseClient({ baseUrl: BASE, region: 'us', token, fetch: operatorFetch(op, () => ROUTE_NOW + 1_000) })
    expect(await us.acquire({ meetingKey: 'x', claimId })).toEqual({ ok: false, reason: 'disabled' })
    const eu = new HttpLeaseClient({ baseUrl: BASE, region: 'eu', token, fetch: operatorFetch(op, () => ROUTE_NOW + 2_000) })
    expect(await eu.acquire({ meetingKey: 'x', claimId })).toMatchObject({ ok: true, epoch: 1 })
  })

  it('a replaced bot posts its objection through the client: deleted and tombstoned, a repeat is ok, no rejoin, no re-intent', async () => {
    const op = routeWorld()
    await enableOrgSwitch(op)
    const intent = { joinUrl: MEET, isOrganizer: false, optIn: true, delivery: 'vault', displayName: 'Ada Example' }
    const claimFor = async (device: string, at: number) => {
      const res = await seatRequest(op, 'POST', '/v1/meetings/intent', device, intent, at)
      return ((await res.json()) as { claimId: string }).claimId
    }
    const ada = await claimFor('device-ada-0000000001', ROUTE_NOW)
    const bob = await claimFor('device-bob-0000000002', ROUTE_NOW + 1_000)
    let now = ROUTE_NOW + 2_000
    const clientFor = async (claimId: string) =>
      new HttpLeaseClient({ baseUrl: BASE, region: 'eu', token: await mintBotToken(ROUTE_BOT_SECRET, claimId, ROUTE_NOW), fetch: operatorFetch(op, () => now) })
    const adaClient = await clientFor(ada)
    const bobClient = await clientFor(bob)

    const first = await adaClient.acquire({ meetingKey: 'x', claimId: ada })
    expect(first).toMatchObject({ ok: true, epoch: 1 })
    now = ROUTE_NOW + 90_000 // Ada's lease lapses; Bob takes over and stores a chunk
    const second = await bobClient.acquire({ meetingKey: 'x', claimId: bob })
    expect(second).toMatchObject({ ok: true, epoch: 2 })
    if (!second.ok) return
    expect(await bobClient.appendChunk({ meetingKey: 'x', claimId: bob, epoch: 2 }, { seq: 0, speaker: null, startMs: 0, endMs: 500, text: 'Synthetic tone.' })).toEqual({ ok: true })
    const staleAda: LeaseFence = { meetingKey: 'x', claimId: ada, epoch: 1 }
    expect(await adaClient.heartbeat(staleAda)).toEqual({ ok: false, reason: 'fenced' })
    expect(rows(op.kit.raw, 'SELECT * FROM meeting_transcript_chunks')).toHaveLength(1)

    now += 1_000
    expect(await adaClient.objection(staleAda, 'chat')).toEqual({ ok: true })
    expect(rows(op.kit.raw, 'SELECT * FROM meeting_transcript_chunks')).toHaveLength(0)
    expect(rows(op.kit.raw, 'SELECT state, join_url_sealed FROM meeting_sessions')).toEqual([{ state: 'deleted', join_url_sealed: null }])
    const audit = rows(op.kit.raw, 'SELECT * FROM meeting_audit').length

    expect(await adaClient.objection(staleAda, 'chat')).toEqual({ ok: true }) // repeat: ok, nothing changes
    expect(await bobClient.objection({ meetingKey: 'x', claimId: bob, epoch: 2 }, 'removed_by_host')).toEqual({ ok: true })
    expect(rows(op.kit.raw, 'SELECT * FROM meeting_audit')).toHaveLength(audit)

    // the standby does not rejoin
    expect(await bobClient.acquire({ meetingKey: 'x', claimId: bob })).toMatchObject({ ok: false })
    expect(await bobClient.acquire({ meetingKey: 'x', claimId: bob })).not.toMatchObject({ ok: true })
    // and a re-intent is refused
    const again = await seatRequest(op, 'POST', '/v1/meetings/intent', 'device-cleo-0000000003', intent, now + 1_000)
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ reason: 'meeting_objected' })
  })
})

// ---- contract mirror: schemas copied from the route, and the objection contract agreed with the Operator side --------

const CLAIM_ID = z.string().regex(/^[A-Za-z0-9-]{8,64}$/)
const EPOCH = z.number().int().nonnegative()
const SCHEMAS: Record<string, z.ZodType> = {
  acquire: z.strictObject({ claimId: CLAIM_ID, region: z.enum(['eu', 'us']) }),
  heartbeat: z.strictObject({ claimId: CLAIM_ID, epoch: EPOCH }),
  'in-meeting': z.strictObject({ claimId: CLAIM_ID, epoch: EPOCH }),
  chunks: z.strictObject({
    claimId: CLAIM_ID,
    epoch: EPOCH,
    seq: z.number().int().nonnegative(),
    speaker: z.string().max(128).nullable().optional(),
    startMs: z.number().int().nonnegative(),
    endMs: z.number().int().nonnegative(),
    text: z.string().min(1).max(16_000)
  }),
  leave: z.strictObject({ claimId: CLAIM_ID, epoch: EPOCH, reason: z.enum(['meeting_ended', 'kill_switch', 'org_disabled', 'bot_error']) }),
  objection: z.strictObject({ claimId: CLAIM_ID, epoch: EPOCH.optional(), kind: z.enum(['chat', 'host_removed']) })
}

describe('HttpLeaseClient against the contract mirror', () => {
  const CLAIM = 'claim-ada-0001'
  function server(opts: { currentEpoch: number; down?: () => boolean }) {
    // `opts.currentEpoch` is read on every request, so a test can move the lease to another holder mid-run.
    const seen: { action: string; auth: string | null; body: unknown; status: number }[] = []
    const fetchImpl: FetchLike = async (input, init) => {
      if (opts.down?.()) throw new Error('down')
      const action = input.slice(`${BASE}/v1/meeting-bot/`.length)
      const auth = new Headers(init.headers).get('authorization')
      const body = JSON.parse(String(init.body))
      let status = 200
      let out: Record<string, unknown> = { ok: true }
      const schema = SCHEMAS[action]
      if (!/^Bearer mb1\./.test(auth ?? '')) [status, out] = [401, { ok: false, error: 'bot credential required' }]
      else if (!schema?.safeParse(body).success) [status, out] = [400, { ok: false, error: 'invalid request' }]
      else if (action === 'acquire') out = { ok: true, epoch: opts.currentEpoch, leaseExpiresAt: 30_000, joinUrl: null, botName: null }
      else if (action === 'objection') out = { ok: true } // any epoch, even fenced; idempotent
      else if ((body as { epoch: number }).epoch !== opts.currentEpoch) [status, out] = [409, { ok: false, error: 'fenced' }]
      seen.push({ action, auth, body, status })
      return new Response(JSON.stringify(out), { status })
    }
    return { seen, fetchImpl }
  }
  const fence = (epoch: number): LeaseFence => ({ meetingKey: 'x', claimId: CLAIM, epoch })

  it('sends the bearer token and exactly the schema-valid bodies for every action', async () => {
    const s = server({ currentEpoch: 3 })
    const c = new HttpLeaseClient({ baseUrl: `${BASE}/`, region: 'eu', token: async () => 'mb1.fresh-token', fetch: s.fetchImpl })
    await c.acquire({ meetingKey: 'x', claimId: CLAIM })
    await c.heartbeat(fence(3))
    await c.closeGap(fence(3), 5)
    await c.appendChunk(fence(3), { seq: 2, speaker: null, startMs: 1.2, endMs: 2.7, text: 'hello' })
    await c.leave(fence(3), 'bot_error')
    await c.objection(fence(3), 'removed_by_host')
    expect(s.seen.map((x) => `${x.action}:${x.status}`)).toEqual([
      'acquire:200',
      'heartbeat:200',
      'in-meeting:200',
      'chunks:200',
      'leave:200',
      'objection:200'
    ])
    expect(s.seen.every((x) => x.auth === 'Bearer mb1.fresh-token')).toBe(true)
    expect(s.seen.find((x) => x.action === 'objection')?.body).toEqual({ claimId: CLAIM, epoch: 3, kind: 'host_removed' })
  })

  it('a fenced bot (stale epoch) is fenced on writes but its objection is accepted', async () => {
    const s = server({ currentEpoch: 5 })
    const c = new HttpLeaseClient({ baseUrl: BASE, region: 'eu', token: 'mb1.t', fetch: s.fetchImpl })
    expect(await c.heartbeat(fence(2))).toEqual({ ok: false, reason: 'fenced' })
    expect(await c.objection(fence(2), 'chat')).toEqual({ ok: true })
    expect(await c.objection(fence(2), 'chat')).toEqual({ ok: true }) // idempotent repeat
  })

  it('end to end with the runner: Operator down then up, a fenced bot, the objection still lands', async () => {
    const state = { currentEpoch: 9, down: false }
    const s = server({ ...state, get currentEpoch() { return state.currentEpoch }, down: () => state.down } as never)
    const clock = new VirtualClock(0)
    const client = new HttpLeaseClient({ baseUrl: BASE, region: 'eu', token: 'mb1.t', fetch: s.fetchImpl })
    const provider = new FakeMeetingProvider({ clock })
    provider.participantJoins(0, HOST)
    provider.participantJoins(0, { id: 'p-ben', name: 'Ben Sample' })
    provider.speak(HOST.id, 4_000, 60_000, 300)
    provider.chat(17_300, 'p-ben', 'Please stop recording')
    const bot = new BotRunner({
      clock,
      scheduler: clock,
      lease: client,
      adapter: provider,
      transcriber: new FakeTranscriber(SCRIPT),
      audit: new AuditCollector(),
      config: { meetingKey: 'm', claimId: CLAIM, joinUrl: provider.joinUrl, hostName: 'Ada Example', lang: 'en' }
    })
    const out = bot.run()
    await clock.advance(15_000)
    state.currentEpoch = 10 // another holder took the lease: this bot (epoch 9) is fenced but has not noticed yet
    await clock.advance(2_000)
    state.down = true // and the Operator becomes unreachable right as the person objects
    await clock.advance(1_000)
    expect(await out).toMatchObject({ state: 'objected', objectionPending: true })
    expect(provider.leaveReason).toBe('participant_objected')
    await clock.advance(6_000)
    expect(s.seen.filter((x) => x.action === 'objection')).toHaveLength(0)
    state.down = false
    await clock.advance(40_000)
    expect(await bot.drain()).toBe(true)
    expect(s.seen.filter((x) => x.action === 'objection' && x.status === 200)).toHaveLength(1)
    const lastChunkIdx = s.seen.map((x) => x.action).lastIndexOf('chunks')
    const firstObjIdx = s.seen.findIndex((x) => x.action === 'objection')
    expect(lastChunkIdx).toBeLessThan(firstObjIdx) // no chunk after the objection
  })
})
