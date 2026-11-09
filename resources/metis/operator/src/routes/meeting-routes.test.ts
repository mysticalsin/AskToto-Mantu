/**
 * CAP-41 routes through the real Worker entry (`handleRequest`): request in, response out, on node:sqlite D1 over the
 * real claim protocol. Covers the three audiences (seat HMAC, bot bearer, admin Access), auth refusals for each, fencing
 * 409, kill switch and org switch leave, stop-and-delete, winner versus standby status, quotas and log hygiene.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleRequest, type Env } from '../index'
import { MEETING_CLAIM_MIGRATIONS } from '../meeting-claims'
import { meetingKit, one, rows, type Kit } from '../meeting-claims-test-kit'
import { mintBotToken } from '../meeting-bot-token'
import { UNVERIFIED_DEVICE_PREFIX, seatRequest } from '../meeting-routes-test-kit'
import { memoryStore, type OperatorStore } from '../store'
import {
  TEST_ADMIN_EMAIL,
  TEST_ADMIN_EMAILS,
  TEST_INGEST_SECRET,
  TEST_OWNER_EMAIL,
  TEST_PROMPT_KEY,
  TEST_VAULT_KEY
} from '../test-fixtures'

// A synthetic bot secret injected by the test; the real one is a Worker secret binding.
const BOT_SECRET = 'test-only-bot-secret-0000000000000001'
const NOW = 1_725_000_000_000
const SEC = 1000
const MEET_URL = 'https://meet.google.com/abc-defg-hij?authuser=0&pwd=hunter2'
const DEV_A = 'device-ada-example-0001'
const DEV_B = 'device-bob-example-0002'
const UUID_SHAPE = /^[0-9a-f-]{36}$/

interface World {
  kit: Kit
  store: OperatorStore
  env: Env
}

function world(over: Partial<Env> = {}): World {
  const kit = meetingKit()
  const store = memoryStore()
  const env: Env = {
    DB: kit.db,
    OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET,
    OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
    OPERATOR_VAULT_KEY: TEST_VAULT_KEY,
    OPERATOR_SKILL_PRIVATE_KEY: '',
    ADMIN_EMAILS: TEST_ADMIN_EMAILS,
    OWNER_EMAILS: TEST_OWNER_EMAIL,
    MEETING_BOT_SECRET: BOT_SECRET,
    ...over
  }
  return { kit, store, env }
}

async function enableOrg(w: World, patch: Record<string, unknown> = {}): Promise<void> {
  await w.store.putSetting('meetingBot', JSON.stringify({ enabled: true, ...patch }), 'test', NOW)
}

async function seatCall(w: World, method: string, path: string, device: string, body?: unknown, now = NOW) {
  // Each test device is its own verified person unless it is named like an unverified one, and signs with its own licence.
  return seatRequest(w, method as 'GET' | 'POST', path, device, body, now)
}

async function botCall(
  w: World,
  action: string,
  claimId: string,
  body: Record<string, unknown>,
  now = NOW,
  token?: string | null
) {
  const bearer = token === undefined ? await mintBotToken(BOT_SECRET, claimId, now) : token
  const payload = action === 'acquire' ? { region: 'eu', ...body } : body
  const req = new Request(`https://operator.test/v1/meeting-bot/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify({ claimId, ...payload })
  })
  return handleRequest(req, w.env, {}, { store: w.store, now })
}

const as = (email: string | null) => ({ getIdentity: async () => (email ? { email } : null) })
async function adminCall(w: World, method: string, path: string, email: string | null, body?: unknown, now = NOW) {
  const req = new Request(`https://operator.test${path}`, {
    method,
    headers: method === 'GET' ? {} : { 'content-type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {})
  })
  return handleRequest(req, w.env, { access: as(email) }, { store: w.store, now })
}

const intentBody = (over: Record<string, unknown> = {}) => ({
  joinUrl: MEET_URL,
  isOrganizer: false,
  optIn: true,
  delivery: 'vault',
  displayName: 'Ada Example',
  scheduledStartAt: NOW,
  scheduledEndAt: NOW + 3_600_000,
  ...over
})

async function intent(w: World, device: string, over: Record<string, unknown> = {}, now = NOW) {
  const res = await seatCall(w, 'POST', '/v1/meetings/intent', device, intentBody(over), now)
  return { res, json: (await res.json()) as Record<string, unknown> }
}

async function claimFor(w: World, device: string, over: Record<string, unknown> = {}, now = NOW): Promise<string> {
  const r = await intent(w, device, over, now)
  expect(r.res.status, JSON.stringify(r.json)).toBe(200)
  return r.json.claimId as string
}

afterEach(() => vi.restoreAllMocks())

describe('seat routes: auth and validation', () => {
  it('every seat path refuses an unsigned request with 401', async () => {
    const w = world()
    for (const [method, path] of [
      ['POST', '/v1/meetings/intent'],
      ['GET', '/v1/meetings/status?claimId=abcdefgh-1'],
      ['POST', '/v1/meetings/withdraw'],
      ['POST', '/v1/meetings/objection']
    ] as const) {
      const res = await handleRequest(
        new Request(`https://operator.test${path}`, { method, body: method === 'GET' ? undefined : '{}' }),
        w.env,
        {},
        { store: w.store, now: NOW }
      )
      expect(res.status, path).toBe(401)
    }
  })

  it('a bad signature is 401 and a bot token is not a seat credential', async () => {
    const w = world()
    const req = new Request('https://operator.test/v1/meetings/intent', {
      method: 'POST',
      headers: { authorization: `Bearer ${await mintBotToken(BOT_SECRET, 'claim-0001-abcd', NOW)}` },
      body: JSON.stringify(intentBody())
    })
    expect((await handleRequest(req, w.env, {}, { store: w.store, now: NOW })).status).toBe(401)
  })

  it('refuses with the right method, strict bodies and no echo of the input', async () => {
    const w = world()
    await enableOrg(w)
    expect((await seatCall(w, 'GET', '/v1/meetings/intent', DEV_A)).status).toBe(405)
    expect((await seatCall(w, 'POST', '/v1/meetings/status', DEV_A, {})).status).toBe(405)
    const extra = await intent(w, DEV_A, { surprise: 1 })
    expect(extra.res.status).toBe(400)
    expect(JSON.stringify(extra.json)).not.toContain('surprise')
    expect((await intent(w, DEV_A, { delivery: 'none' })).res.status).toBe(400)
    expect((await intent(w, DEV_A, { displayName: '   ' })).res.status).toBe(400)
    const host = await intent(w, DEV_A, { joinUrl: 'https://evil.example/j/123456789?pwd=secret' })
    expect(host.res.status).toBe(400)
    expect(JSON.stringify(host.json)).not.toContain('secret')
    expect((await seatCall(w, 'POST', '/v1/meetings/withdraw', DEV_A, { claimId: 'x' })).status).toBe(400)
    expect(
      (await seatCall(w, 'POST', '/v1/meetings/withdraw', DEV_A, { claimId: 'abcdefgh-1', extra: true })).status
    ).toBe(400)
  })

  it('needs an explicit opt-in', async () => {
    const w = world()
    await enableOrg(w)
    const r = await intent(w, DEV_A, { optIn: false })
    expect(r.res.status).toBe(403)
    expect(r.json.reason).toBe('not_opted_in')
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_claims')).toHaveLength(0)
  })

  it('is closed by default (org switch off) and honours the kill switch', async () => {
    const w = world()
    const off = await intent(w, DEV_A)
    expect(off.res.status).toBe(403)
    expect(off.json.reason).toBe('org_disabled')
    await enableOrg(w, { killSwitch: true })
    const killed = await intent(w, DEV_A)
    expect(killed.json.reason).toBe('kill_switch')
    const w2 = world({ MEETING_BOT_DISABLED: '1' })
    await enableOrg(w2)
    expect((await intent(w2, DEV_A)).json.reason).toBe('kill_switch')
  })

  it('rate limits intent registration per device', async () => {
    const w = world()
    await enableOrg(w)
    let last = 0
    for (let i = 0; i < 11; i++) last = (await intent(w, DEV_A)).res.status
    expect(last).toBe(429)
    expect((await intent(w, DEV_B)).res.status).toBe(200)
  })
})

describe('seat routes: intent, status, winner versus standby', () => {
  it('registers intent, seals the join URL and never stores or returns it', async () => {
    const w = world()
    await enableOrg(w)
    const r = await intent(w, DEV_A, { isOrganizer: true })
    expect(r.res.status).toBe(200)
    expect(r.json).toMatchObject({ ok: true, role: 'standby', state: 'scheduled', created: true })
    expect(String(r.json.meetingKey)).toMatch(/^m1:/)
    expect(JSON.stringify(r.json)).not.toMatch(/abc-defg-hij|hunter2/)
    const s = one<{ join_url_sealed: Uint8Array; org_id: string; region: string }>(
      w.kit.raw,
      'SELECT * FROM meeting_sessions'
    )!
    expect(Buffer.from(s.join_url_sealed).toString('utf8')).not.toMatch(/abc-defg-hij|hunter2|meet\.google/)
    expect(s.org_id).toBe('org-default')
    expect(s.region).toBe('eu')
  })

  it('the same meeting from two URL variants lands on one session', async () => {
    const w = world()
    await enableOrg(w)
    const a = await intent(w, DEV_A)
    const b = await intent(
      w,
      DEV_B,
      { joinUrl: 'https://meet.google.com/ABC-defg-hij', displayName: 'Bob Example' },
      NOW + SEC
    )
    expect(b.json.meetingKey).toBe(a.json.meetingKey)
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_sessions')).toHaveLength(1)
  })

  it('status: the winner is active, the other seat is standby and sees who takes notes for it', async () => {
    const w = world()
    await enableOrg(w)
    const a = await claimFor(w, DEV_A)
    const b = await claimFor(w, DEV_B, { displayName: 'Bob Example' }, NOW + SEC)
    const standbyBefore = await (
      await seatCall(w, 'GET', `/v1/meetings/status?claimId=${b}`, DEV_B, undefined, NOW + 2 * SEC)
    ).json()
    expect(standbyBefore).toMatchObject({ ok: true, role: 'standby', notesBy: null, gaps: 0, disabled: null })
    const acq = await botCall(w, 'acquire', a, {}, NOW + 3 * SEC)
    expect(acq.status).toBe(200)
    const winner = await (
      await seatCall(w, 'GET', `/v1/meetings/status?claimId=${a}`, DEV_A, undefined, NOW + 4 * SEC)
    ).json()
    expect(winner).toMatchObject({ role: 'active', notesBy: 'Ada Example', state: 'active' })
    const standby = await (
      await seatCall(w, 'GET', `/v1/meetings/status?claimId=${b}`, DEV_B, undefined, NOW + 4 * SEC)
    ).json()
    expect(standby).toMatchObject({ role: 'standby', notesBy: 'Ada Example', state: 'active' })
    expect(JSON.stringify(standby)).not.toMatch(/delivery|email|Bob|device/)
  })

  it('status of a claim that belongs to another device is 404, and status reports the org switch and kill switch', async () => {
    const w = world()
    await enableOrg(w)
    const a = await claimFor(w, DEV_A)
    expect((await seatCall(w, 'GET', `/v1/meetings/status?claimId=${a}`, DEV_B)).status).toBe(404)
    expect((await seatCall(w, 'GET', '/v1/meetings/status', DEV_A)).status).toBe(400)
    await w.store.putSetting('meetingBot', JSON.stringify({ enabled: true, killSwitch: true }), 't', NOW)
    expect(await (await seatCall(w, 'GET', `/v1/meetings/status?claimId=${a}`, DEV_A)).json()).toMatchObject({
      disabled: 'kill_switch'
    })
    await w.store.putSetting('meetingBot', JSON.stringify({ enabled: false }), 't', NOW)
    expect(await (await seatCall(w, 'GET', `/v1/meetings/status?claimId=${a}`, DEV_A)).json()).toMatchObject({
      disabled: 'org_disabled'
    })
  })

  it('withdrawing the holder fences its bot; withdrawing a standby only releases the claim', async () => {
    const w = world()
    await enableOrg(w)
    const a = await claimFor(w, DEV_A)
    const b = await claimFor(w, DEV_B, { displayName: 'Bob Example' }, NOW + SEC)
    const acq = (await (await botCall(w, 'acquire', a, {}, NOW + 2 * SEC)).json()) as { epoch: number }
    await botCall(w, 'in-meeting', a, { epoch: acq.epoch }, NOW + 3 * SEC)
    const bw = await seatCall(w, 'POST', '/v1/meetings/withdraw', DEV_B, { claimId: b }, NOW + 4 * SEC)
    expect(await bw.json()).toEqual({ ok: true, wasHolder: false })
    expect((await botCall(w, 'heartbeat', a, { epoch: acq.epoch }, NOW + 5 * SEC)).status).toBe(200)
    const aw = await seatCall(w, 'POST', '/v1/meetings/withdraw', DEV_A, { claimId: a }, NOW + 6 * SEC)
    expect(await aw.json()).toEqual({ ok: true, wasHolder: true })
    const hb = await botCall(w, 'heartbeat', a, { epoch: acq.epoch }, NOW + 7 * SEC)
    expect(hb.status).toBe(409)
    expect(await hb.json()).toMatchObject({ ok: false, error: 'fenced' })
    expect(one(w.kit.raw, 'SELECT reason FROM meeting_gaps')).toMatchObject({ reason: 'withdrawn' })
    expect((await seatCall(w, 'POST', '/v1/meetings/withdraw', DEV_A, { claimId: a }, NOW + 8 * SEC)).status).toBe(409)
    expect((await seatCall(w, 'POST', '/v1/meetings/withdraw', DEV_B, { claimId: a }, NOW + 8 * SEC)).status).toBe(404)
  })

  it('stop and delete: removes transcript, fences the bot, tombstones the meeting and refuses re-intent', async () => {
    const w = world()
    await enableOrg(w)
    const a = await claimFor(w, DEV_A)
    const b = await claimFor(w, DEV_B, { displayName: 'Bob Example' }, NOW + SEC)
    const acq = (await (await botCall(w, 'acquire', a, {}, NOW + 2 * SEC)).json()) as { epoch: number }
    const chunk = await botCall(
      w,
      'chunks',
      a,
      { epoch: acq.epoch, seq: 0, speaker: 'Ada Example', startMs: 0, endMs: 900, text: 'Synthetic words only.' },
      NOW + 3 * SEC
    )
    expect(chunk.status).toBe(200)
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_transcript_chunks')).toHaveLength(1)
    expect((await seatCall(w, 'POST', '/v1/meetings/objection', DEV_A, { claimId: b }, NOW + 4 * SEC)).status).toBe(404)
    const del = await seatCall(w, 'POST', '/v1/meetings/objection', DEV_B, { claimId: b }, NOW + 4 * SEC)
    expect(await del.json()).toEqual({ ok: true, state: 'deleted', alreadyDeleted: false })
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_transcript_chunks')).toHaveLength(0)
    expect(one(w.kit.raw, 'SELECT state, join_url_sealed FROM meeting_sessions')).toMatchObject({
      state: 'deleted',
      join_url_sealed: null
    })
    expect(
      rows<{ status: string }>(w.kit.raw, 'SELECT status FROM meeting_claims').every((c) => c.status === 'revoked')
    ).toBe(true)
    expect((await botCall(w, 'heartbeat', a, { epoch: acq.epoch }, NOW + 5 * SEC)).status).toBe(409)
    expect(
      (
        await botCall(
          w,
          'chunks',
          a,
          { epoch: acq.epoch, seq: 1, startMs: 1000, endMs: 1500, text: 'late' },
          NOW + 5 * SEC
        )
      ).status
    ).toBe(409)
    const again = await seatCall(w, 'POST', '/v1/meetings/objection', DEV_B, { claimId: b }, NOW + 6 * SEC)
    expect(await again.json()).toMatchObject({ alreadyDeleted: true })
    const re = await intent(w, 'device-carol-example-3', { displayName: 'Carol Example' }, NOW + 7 * SEC)
    expect(re.res.status).toBe(409)
    expect(re.json.reason).toBe('meeting_objected')
    const events = rows<{ event: string }>(w.kit.raw, 'SELECT event FROM meeting_audit').map((r) => r.event)
    expect(events).toEqual(expect.arrayContaining(['objection', 'delete']))
  })
})

describe('bot routes: auth', () => {
  it('refuses missing, malformed, wrong-secret, expired and wrong-claim credentials', async () => {
    const w = world()
    await enableOrg(w)
    const a = await claimFor(w, DEV_A)
    expect((await botCall(w, 'acquire', a, {}, NOW, null)).status).toBe(401)
    expect((await botCall(w, 'acquire', a, {}, NOW, 'not-a-token')).status).toBe(401)
    expect(
      (await botCall(w, 'acquire', a, {}, NOW, await mintBotToken('some-other-secret-value', a, NOW))).status
    ).toBe(401)
    const expired = await mintBotToken(BOT_SECRET, a, NOW - 10 * 3_600_000)
    expect((await botCall(w, 'acquire', a, {}, NOW, expired)).status).toBe(401)
    const b = await claimFor(w, DEV_B, { displayName: 'Bob Example' }, NOW + SEC)
    const forB = await mintBotToken(BOT_SECRET, b, NOW)
    expect((await botCall(w, 'acquire', a, {}, NOW, forB)).status).toBe(403)
    const tampered = (await mintBotToken(BOT_SECRET, a, NOW)).replace(/.$/, (c) => (c === '0' ? '1' : '0'))
    expect((await botCall(w, 'acquire', a, {}, NOW, tampered)).status).toBe(401)
    expect(rows(w.kit.raw, `SELECT * FROM meeting_audit WHERE event = 'acquire'`)).toHaveLength(0)
  })

  it('a device-HMAC seat and an admin identity are not bot credentials', async () => {
    const w = world()
    await enableOrg(w)
    const a = await claimFor(w, DEV_A)
    const res = await seatCall(w, 'POST', '/v1/meeting-bot/acquire', DEV_A, { claimId: a })
    expect(res.status).toBe(401)
    const req = new Request('https://operator.test/v1/meeting-bot/acquire', {
      method: 'POST',
      body: JSON.stringify({ claimId: a })
    })
    expect(
      (await handleRequest(req, w.env, { access: as(TEST_OWNER_EMAIL) }, { store: w.store, now: NOW })).status
    ).toBe(401)
  })

  it('answers 503 when the bot secret binding is absent', async () => {
    const w = world({ MEETING_BOT_SECRET: undefined })
    const res = await botCall(w, 'acquire', 'claim-0001-abcd', {}, NOW, 'Bearer-less')
    expect(res.status).toBe(503)
  })

  it('validates bodies strictly and only POST is allowed', async () => {
    const w = world()
    await enableOrg(w)
    const a = await claimFor(w, DEV_A)
    expect((await botCall(w, 'heartbeat', a, {})).status).toBe(400)
    expect((await botCall(w, 'heartbeat', a, { epoch: -1 })).status).toBe(400)
    expect((await botCall(w, 'acquire', a, { extra: 1 })).status).toBe(400)
    expect((await botCall(w, 'leave', a, { epoch: 1, reason: 'because' })).status).toBe(400)
    expect((await botCall(w, 'nope', a, {})).status).toBe(404)
    const token = await mintBotToken(BOT_SECRET, a, NOW)
    const get = new Request('https://operator.test/v1/meeting-bot/acquire', {
      method: 'GET',
      headers: { authorization: `Bearer ${token}` }
    })
    expect((await handleRequest(get, w.env, {}, { store: w.store, now: NOW })).status).toBe(405)
  })
})

describe('bot routes: lifecycle and fencing', () => {
  it('acquire hands the bot its epoch, bot name and join URL; the rest of the lifecycle works', async () => {
    const w = world()
    await enableOrg(w)
    const a = await claimFor(w, DEV_A)
    const acq = await botCall(w, 'acquire', a, {}, NOW + SEC)
    const got = (await acq.json()) as Record<string, unknown>
    expect(got).toMatchObject({
      ok: true,
      epoch: 1,
      botName: 'Métis notes for Ada Example',
      provider: 'meet',
      region: 'eu',
      joinUrl: MEET_URL
    })
    const epoch = got.epoch as number
    expect(await (await botCall(w, 'heartbeat', a, { epoch }, NOW + 2 * SEC)).json()).toMatchObject({
      ok: true,
      leave: null
    })
    expect((await botCall(w, 'in-meeting', a, { epoch }, NOW + 3 * SEC)).status).toBe(200)
    const body = {
      epoch,
      seq: 0,
      speaker: 'Ada Example',
      startMs: 0,
      endMs: 1000,
      text: 'Hello from a synthetic tone.'
    }
    expect(await (await botCall(w, 'chunks', a, body, NOW + 4 * SEC)).json()).toEqual({ ok: true, duplicate: false })
    expect(await (await botCall(w, 'chunks', a, body, NOW + 5 * SEC)).json()).toEqual({ ok: true, duplicate: true })
    const stored = one<{ text_sealed: Uint8Array }>(w.kit.raw, 'SELECT text_sealed FROM meeting_transcript_chunks')!
    expect(Buffer.from(stored.text_sealed).toString('utf8')).not.toContain('synthetic')
    expect((await botCall(w, 'chunks', a, { ...body, seq: 1, endMs: -5, startMs: 10 }, NOW + 5 * SEC)).status).toBe(400)
    const end = await botCall(w, 'leave', a, { epoch, reason: 'meeting_ended' }, NOW + 6 * SEC)
    expect(await end.json()).toEqual({ ok: true, ended: true, summaryReady: true })
    expect(one(w.kit.raw, 'SELECT state FROM meeting_sessions')).toMatchObject({ state: 'ended' })
    expect((await botCall(w, 'heartbeat', a, { epoch }, NOW + 7 * SEC)).status).toBe(409)
  })

  it('a stale holder gets 409 fenced after a takeover; the new holder writes at the new epoch', async () => {
    const w = world()
    await enableOrg(w)
    const a = await claimFor(w, DEV_A)
    const b = await claimFor(w, DEV_B, { displayName: 'Bob Example' }, NOW + SEC)
    const first = (await (await botCall(w, 'acquire', a, {}, NOW + 2 * SEC)).json()) as { epoch: number }
    // The winner stops heartbeating. Past the 30 s lease the standby acquires; the gap is recorded.
    const later = NOW + 50 * SEC
    await seatCall(w, 'GET', `/v1/meetings/status?claimId=${b}`, DEV_B, undefined, later - SEC)
    const second = (await (await botCall(w, 'acquire', b, {}, later)).json()) as { ok: boolean; epoch: number }
    expect(second).toMatchObject({ ok: true, epoch: 2 })
    const stale = await botCall(
      w,
      'chunks',
      a,
      { epoch: first.epoch, seq: 5, startMs: 0, endMs: 10, text: 'stale write' },
      later + SEC
    )
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({ ok: false, error: 'fenced' })
    expect((await botCall(w, 'heartbeat', a, { epoch: first.epoch }, later + SEC)).status).toBe(409)
    expect((await botCall(w, 'leave', a, { epoch: first.epoch, reason: 'bot_error' }, later + SEC)).status).toBe(409)
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_transcript_chunks')).toHaveLength(0)
    expect(
      (await botCall(w, 'chunks', b, { epoch: 2, seq: 0, startMs: 0, endMs: 10, text: 'fresh' }, later + 2 * SEC))
        .status
    ).toBe(200)
    expect((await botCall(w, 'in-meeting', b, { epoch: 2 }, later + 3 * SEC)).status).toBe(200)
    expect(one(w.kit.raw, 'SELECT to_at FROM meeting_gaps')).toMatchObject({ to_at: later + 3 * SEC })
    // CAP41-H1 G1 supersedes the old "a fenced objection is 409": an objection is never fenced, it deletes for any claim.
    expect((await botCall(w, 'objection', a, { epoch: first.epoch, kind: 'chat' }, later + 4 * SEC)).status).toBe(200)
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_transcript_chunks')).toHaveLength(0)
  })

  it('the epoch must match: a lower or higher epoch on a live claim is fenced', async () => {
    const w = world()
    await enableOrg(w)
    const a = await claimFor(w, DEV_A)
    const { epoch } = (await (await botCall(w, 'acquire', a, {}, NOW + SEC)).json()) as { epoch: number }
    expect((await botCall(w, 'heartbeat', a, { epoch: epoch + 1 }, NOW + 2 * SEC)).status).toBe(409)
    expect((await botCall(w, 'heartbeat', a, { epoch: epoch - 1 }, NOW + 2 * SEC)).status).toBe(409)
  })

  it('a chat objection from the bot deletes everything and ends takeover', async () => {
    const w = world()
    await enableOrg(w)
    const a = await claimFor(w, DEV_A)
    const b = await claimFor(w, DEV_B, { displayName: 'Bob Example' }, NOW + SEC)
    const { epoch } = (await (await botCall(w, 'acquire', a, {}, NOW + 2 * SEC)).json()) as { epoch: number }
    await botCall(w, 'chunks', a, { epoch, seq: 0, startMs: 0, endMs: 5, text: 'to be deleted' }, NOW + 3 * SEC)
    expect((await botCall(w, 'objection', a, { epoch, kind: 'chat' }, NOW + 4 * SEC)).status).toBe(200)
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_transcript_chunks')).toHaveLength(0)
    const refused = await botCall(w, 'acquire', b, {}, NOW + 5 * SEC)
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ reason: 'claim_inactive' })
  })
})

describe('bot routes: kill switch, org switch, quota', () => {
  it('heartbeat answers leave:true semantics for the kill switch and the org switch', async () => {
    const w = world()
    await enableOrg(w)
    const a = await claimFor(w, DEV_A)
    const b = await claimFor(w, DEV_B, { displayName: 'Bob Example' }, NOW + SEC)
    const { epoch } = (await (await botCall(w, 'acquire', a, {}, NOW + SEC)).json()) as { epoch: number }
    expect(await (await botCall(w, 'heartbeat', a, { epoch }, NOW + 2 * SEC)).json()).toMatchObject({
      ok: true,
      leave: null
    })
    const kill = await adminCall(w, 'POST', '/v1/admin/meeting-bot/kill-switch', TEST_OWNER_EMAIL, { on: true })
    expect(kill.status).toBe(200)
    expect(await (await botCall(w, 'heartbeat', a, { epoch }, NOW + 3 * SEC)).json()).toMatchObject({
      ok: true,
      leave: 'kill_switch'
    })
    await adminCall(w, 'POST', '/v1/admin/meeting-bot/kill-switch', TEST_OWNER_EMAIL, { on: false })
    await adminCall(w, 'PUT', '/v1/admin/meeting-bot/settings.json', TEST_OWNER_EMAIL, { enabled: false })
    expect(await (await botCall(w, 'heartbeat', a, { epoch }, NOW + 4 * SEC)).json()).toMatchObject({
      ok: true,
      leave: 'org_disabled'
    })
    const left = await botCall(w, 'leave', a, { epoch, reason: 'org_disabled' }, NOW + 5 * SEC)
    expect(left.status).toBe(200)
    const again = await botCall(w, 'acquire', b, {}, NOW + 6 * SEC)
    expect(again.status).toBe(403)
    expect(await again.json()).toMatchObject({ reason: 'org_disabled' })
  })

  it('the environment kill switch alone refuses acquire and tells a live bot to leave', async () => {
    const w = world({ MEETING_BOT_DISABLED: 'true' })
    await enableOrg(w)
    const w0 = { ...w, env: { ...w.env, MEETING_BOT_DISABLED: undefined } }
    const a = await claimFor(w0, DEV_A)
    const b = await claimFor(w0, DEV_B, { displayName: 'Bob Example' }, NOW + SEC)
    const { epoch } = (await (await botCall(w0, 'acquire', a, {}, NOW + SEC)).json()) as { epoch: number }
    expect(await (await botCall(w, 'heartbeat', a, { epoch }, NOW + 2 * SEC)).json()).toMatchObject({
      leave: 'kill_switch'
    })
    await botCall(w, 'leave', a, { epoch, reason: 'kill_switch' }, NOW + 3 * SEC)
    expect(await (await botCall(w, 'acquire', b, {}, NOW + 4 * SEC)).json()).toMatchObject({ reason: 'kill_switch' })
  })

  it('refuses acquire over the concurrency cap and the monthly minutes quota', async () => {
    const w = world()
    await enableOrg(w, { maxConcurrentBots: 1 })
    const a = await claimFor(w, DEV_A)
    const other = 'https://meet.google.com/xyz-abcd-efg'
    const c = await claimFor(w, DEV_B, { joinUrl: other, displayName: 'Bob Example' }, NOW + SEC)
    expect((await botCall(w, 'acquire', a, {}, NOW + 2 * SEC)).status).toBe(200)
    const capped = await botCall(w, 'acquire', c, {}, NOW + 3 * SEC)
    expect(capped.status).toBe(403)
    expect(await capped.json()).toMatchObject({ reason: 'quota' })
    const w2 = world()
    await enableOrg(w2, { monthlyBotMinutes: 0 })
    const refused = await intent(w2, DEV_A)
    expect(refused.res.status).toBe(403)
    expect(refused.json.reason).toBe('quota')
  })
})

describe('admin routes', () => {
  it('reads are any-admin, mutations owner-only, anonymous and strangers denied', async () => {
    const w = world()
    expect((await adminCall(w, 'GET', '/v1/admin/meeting-bot/settings.json', null)).status).toBe(401)
    expect((await adminCall(w, 'GET', '/v1/admin/meeting-bot/settings.json', 'stranger@example.test')).status).toBe(401)
    const read = await adminCall(w, 'GET', '/v1/admin/meeting-bot/settings.json', TEST_ADMIN_EMAIL)
    expect(await read.json()).toMatchObject({
      ok: true,
      settings: { enabled: false, killSwitch: false, region: 'eu' },
      isOwner: false
    })
    for (const [method, path, body] of [
      ['PUT', '/v1/admin/meeting-bot/settings.json', { enabled: true }],
      ['POST', '/v1/admin/meeting-bot/kill-switch', { on: true }]
    ] as const) {
      const res = await adminCall(w, method, path, TEST_ADMIN_EMAIL, body)
      expect(res.status, path).toBe(403)
      expect(await res.json()).toMatchObject({ code: 'not-owner' })
    }
    expect(await w.store.getSetting('meetingBot')).toBeNull()
  })

  it('the owner updates switches and quotas with strict validation, audited without content', async () => {
    const w = world()
    const ok = await adminCall(w, 'PUT', '/v1/admin/meeting-bot/settings.json', TEST_OWNER_EMAIL, {
      enabled: true,
      maxConcurrentBots: 3,
      monthlyBotMinutes: 600,
      retentionDays: 14,
      region: 'us'
    })
    expect(await ok.json()).toMatchObject({
      ok: true,
      settings: { enabled: true, maxConcurrentBots: 3, monthlyBotMinutes: 600, retentionDays: 14, region: 'us' }
    })
    for (const bad of [
      { enabled: 'yes' },
      { maxConcurrentBots: 0 },
      { region: 'asia' },
      { surprise: true },
      { retentionDays: 9999 }
    ]) {
      expect((await adminCall(w, 'PUT', '/v1/admin/meeting-bot/settings.json', TEST_OWNER_EMAIL, bad)).status).toBe(400)
    }
    expect(
      (await adminCall(w, 'POST', '/v1/admin/meeting-bot/kill-switch', TEST_OWNER_EMAIL, { on: 'x' })).status
    ).toBe(400)
    const audit = await w.store.listAudit(10, { action: 'meeting-bot.settings' })
    expect(audit.length).toBe(1)
  })

  it('a stored region is honoured by new sessions and bot minutes show on the settings read', async () => {
    const w = world()
    await enableOrg(w, { region: 'us', monthlyBotMinutes: 600 })
    await intent(w, DEV_A)
    expect(one(w.kit.raw, 'SELECT region FROM meeting_sessions')).toMatchObject({ region: 'us' })
    const read = await (await adminCall(w, 'GET', '/v1/admin/meeting-bot/settings.json', TEST_ADMIN_EMAIL)).json()
    expect(read).toMatchObject({ botMinutesUsed: 0, effectiveKillSwitch: false })
  })

  it('the audit read is owner-only, validated, newest first and content-free', async () => {
    const w = world()
    await enableOrg(w)
    const a = await claimFor(w, DEV_A)
    const acq = await botCall(w, 'acquire', a, {}, NOW + SEC)
    const { epoch } = (await acq.json()) as { epoch: number }
    await botCall(w, 'chunks', a, { epoch, seq: 0, startMs: 0, endMs: 5, text: 'private words' }, NOW + 2 * SEC)
    await botCall(w, 'leave', a, { epoch, reason: 'meeting_ended' }, NOW + 3 * SEC)
    expect((await adminCall(w, 'GET', '/v1/admin/meeting-bot/audit.json', null)).status).toBe(401)
    // CAP41-H1 P-A/P-C: the audit trail is owner-only; an ordinary admin is refused.
    const denied = await adminCall(w, 'GET', '/v1/admin/meeting-bot/audit.json?limit=20', TEST_ADMIN_EMAIL)
    expect(denied.status).toBe(403)
    expect(await denied.json()).toMatchObject({ code: 'not-owner' })
    const res = await adminCall(w, 'GET', '/v1/admin/meeting-bot/audit.json?limit=20', TEST_OWNER_EMAIL)
    const body = (await res.json()) as { rows: { event: string; id: number }[] }
    expect(body.rows.map((r) => r.event)).toEqual(['leave', 'acquire', 'intent'])
    const text = JSON.stringify(body)
    expect(text).not.toMatch(/private words|Ada Example|abc-defg-hij|hunter2|meet\.google/)
    const keyed = await adminCall(
      w,
      'GET',
      `/v1/admin/meeting-bot/audit.json?meetingKey=${encodeURIComponent('m1:' + 'A'.repeat(43))}`,
      TEST_OWNER_EMAIL
    )
    expect(((await keyed.json()) as { rows: unknown[] }).rows).toHaveLength(0)
    expect(
      (await adminCall(w, 'GET', '/v1/admin/meeting-bot/audit.json?meetingKey=nope', TEST_OWNER_EMAIL)).status
    ).toBe(400)
    expect((await adminCall(w, 'GET', '/v1/admin/meeting-bot/audit.json?limit=0', TEST_OWNER_EMAIL)).status).toBe(400)
  })

  it('without a D1 binding the audit read answers 503 rather than inventing rows', async () => {
    const w = world({ DB: undefined })
    const res = await adminCall(w, 'GET', '/v1/admin/meeting-bot/audit.json', TEST_OWNER_EMAIL)
    expect(res.status).toBe(503)
  })
})

describe('log hygiene', () => {
  it('never logs a bot token, a join URL, a passcode or a display name', async () => {
    const lines: string[] = []
    const spy = vi
      .spyOn(console, 'log')
      .mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(' ')))
    const err = vi
      .spyOn(console, 'error')
      .mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(' ')))
    const w = world()
    await enableOrg(w)
    const a = await claimFor(w, DEV_A)
    const token = await mintBotToken(BOT_SECRET, a, NOW + SEC)
    const acq = await botCall(w, 'acquire', a, {}, NOW + SEC, token)
    expect(acq.status).toBe(200)
    await botCall(w, 'acquire', a, {}, NOW + SEC, 'Bearer-garbage')
    expect(lines.length).toBeGreaterThan(0)
    const all = lines.join('\n')
    expect(all).not.toContain(token)
    expect(all).not.toMatch(/hunter2|abc-defg-hij|meet\.google|Ada Example/)
    expect(all).not.toContain(BOT_SECRET)
    spy.mockRestore()
    err.mockRestore()
  })

  it('claim ids look like opaque identifiers', async () => {
    const w = world()
    await enableOrg(w)
    expect(await claimFor(w, DEV_A)).toMatch(UUID_SHAPE)
    expect(MEETING_CLAIM_MIGRATIONS.length).toBeGreaterThan(0)
  })
})
