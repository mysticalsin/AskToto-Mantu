// G1: an objection is never lost. The bot leaves the meeting at once, stops writing, and keeps retrying the Operator
// (capped exponential backoff) until it gets a 2xx, whether the Operator is down or the bot was just fenced.
import { describe, expect, it } from 'vitest'
import type { FakeLeaseClient } from '../fake/fake-lease'
import { VirtualClock } from '../fake/virtual-clock'
import { GUEST, buildWorld, scriptConversation } from '../scenarios/scenario-kit'
import type { LeaseClient, LeaseFence, ObjectionKind, WriteResult } from './types'
import { OBJECTION_MAX_REFUSALS, OBJECTION_RETRY_MAX_MS } from './types'

interface Spy extends LeaseClient {
  log: { op: string; at: number }[]
  objectionAt: number[]
}

/** Records every call with its virtual time and can fail objections on demand. */
function spy(inner: FakeLeaseClient, now: () => number, failObjection: (n: number) => WriteResult | null): Spy {
  const log: { op: string; at: number }[] = []
  const objectionAt: number[] = []
  const rec = (op: string): void => void log.push({ op, at: now() })
  return {
    log,
    objectionAt,
    acquire: (r) => (rec('acquire'), inner.acquire(r)),
    heartbeat: (f) => (rec('heartbeat'), inner.heartbeat(f)),
    appendChunk: (f, c) => (rec('append'), inner.appendChunk(f, c)),
    closeGap: (f, at) => (rec('closeGap'), inner.closeGap(f, at)),
    leave: (f, r) => (rec('leave'), inner.leave(f, r)),
    objection: async (f: LeaseFence, k: ObjectionKind) => {
      rec('objection')
      objectionAt.push(now())
      const fail = failObjection(objectionAt.length)
      return fail ?? inner.objection(f, k)
    }
  }
}

function objectedWorld(fail: (n: number) => WriteResult | null) {
  let s!: Spy
  const clock = new VirtualClock(0)
  const w = buildWorld({
    clock,
    wrapLease: (lease) => (s = spy(lease, () => clock.now(), fail))
  })
  scriptConversation(w)
  w.provider.chat(17_300, GUEST.id, 'Please stop recording')
  return { w, spy: () => s }
}

const down: WriteResult = { ok: false, reason: 'unavailable' }

describe('G1 objection delivery', () => {
  it('Operator down, then up: the objection is delivered, and the bot has already left', async () => {
    const { w, spy: s } = objectedWorld((n) => (n <= 3 ? down : null))
    await w.clock.advance(18_000)
    const out = await w.outcome
    // Left the meeting immediately, before any retry could have succeeded.
    expect(out).toMatchObject({ state: 'objected', reason: 'participant_objected', objectionPending: true })
    expect(w.provider.leaveReason).toBe('participant_objected')
    expect(w.provider.leftAtMs).toBeLessThanOrEqual(17_600)
    expect(w.lease.session(w.config.meetingKey).state).not.toBe('deleted')
    expect(w.bot.objectionPending).toBe(true)

    await w.clock.advance(60_000)
    expect(await w.bot.drain()).toBe(true)
    expect(w.bot.objectionPending).toBe(false)
    expect(w.lease.session(w.config.meetingKey)).toMatchObject({ state: 'deleted', objection: 'chat', chunks: [] })
    expect(s().objectionAt).toHaveLength(4) // three failures, one success
    expect(w.audit.names()).toContain('objection_delivered')
  })

  it('backs off exponentially up to a cap and keeps going while the Operator stays down', async () => {
    const { w, spy: s } = objectedWorld(() => down)
    await w.clock.advance(17_400)
    await w.outcome
    await w.clock.advance(5 * 60_000)
    const at = s().objectionAt
    const gaps = at.slice(1).map((t, i) => t - at[i])
    expect(gaps.slice(0, 5)).toEqual([1_000, 2_000, 4_000, 8_000, 16_000])
    expect(gaps.slice(5).every((g) => g === OBJECTION_RETRY_MAX_MS)).toBe(true)
    expect(gaps.length).toBeGreaterThan(8)
    expect(w.bot.objectionPending).toBe(true)
  })

  it('a bot that was just fenced still delivers its objection', async () => {
    const { w } = objectedWorld(() => null)
    await w.clock.advance(16_000)
    // The lease lapses and another claim takes over: this bot (epoch 1) is now fenced, but has not noticed yet.
    w.lease.expire(w.config.meetingKey)
    expect(await w.lease.acquire({ meetingKey: w.config.meetingKey, claimId: 'claim-2' })).toMatchObject({ ok: true, epoch: 2 })
    await w.clock.advance(1_400) // 17.4 s: the chat objection lands before the next heartbeat or chunk write
    expect(w.bot.hasObjected).toBe(true)
    await w.clock.advance(5_000)
    expect(await w.bot.drain()).toBe(true)
    expect(w.lease.session(w.config.meetingKey)).toMatchObject({ state: 'deleted', objection: 'chat', chunks: [] })
  })

  it('a fenced answer to the objection is retried, never accepted as final', async () => {
    const fenced: WriteResult = { ok: false, reason: 'fenced' }
    const { w, spy: s } = objectedWorld((n) => (n <= 2 ? fenced : null))
    await w.clock.advance(60_000)
    expect(await w.bot.drain()).toBe(true)
    expect(s().objectionAt).toHaveLength(3)
    expect(w.lease.session(w.config.meetingKey).state).toBe('deleted')
  })

  it('a permanent refusal is retried a bounded number of times, then reported undeliverable', async () => {
    const { w, spy: s } = objectedWorld(() => ({ ok: false, reason: 'refused' }))
    await w.clock.advance(5 * 60_000)
    expect(await w.bot.drain()).toBe(false)
    expect(s().objectionAt).toHaveLength(OBJECTION_MAX_REFUSALS)
    expect(w.audit.names()).toContain('objection_undeliverable')
    expect(w.bot.objectionPending).toBe(false)
  })

  it('never sends a chunk, heartbeat or leave after the objection', async () => {
    const { w, spy: s } = objectedWorld(() => down)
    await w.clock.advance(5 * 60_000)
    const log = s().log
    const first = log.findIndex((e) => e.op === 'objection')
    expect(first).toBeGreaterThan(0)
    expect(log.slice(first).every((e) => e.op === 'objection')).toBe(true)
    // The conversation kept going after 17.3 s (Ada and Ben keep talking); none of it was captured.
    expect(w.bot.snapshot.acceptedFrames).toBeLessThan(40)
    expect(w.transcriber.calls.every((c) => c.endMs <= 17_300 + 500)).toBe(true)
  })

  it('a host removal is delivered the same way', async () => {
    let n = 0
    const w = buildWorld({
      wrapLease: (lease) => ({
        acquire: (r) => lease.acquire(r),
        heartbeat: (f) => lease.heartbeat(f),
        appendChunk: (f, c) => lease.appendChunk(f, c),
        closeGap: (f, at) => lease.closeGap(f, at),
        leave: (f, r) => lease.leave(f, r),
        objection: (f, k) => (++n <= 2 ? Promise.resolve(down) : lease.objection(f, k))
      })
    })
    scriptConversation(w)
    w.provider.removeBot(17_300)
    await w.clock.advance(30_000)
    expect(await w.bot.drain()).toBe(true)
    expect(w.lease.session(w.config.meetingKey)).toMatchObject({ state: 'deleted', objection: 'removed_by_host' })
  })

  it('drain resolves at once for a bot that never objected', async () => {
    const w = buildWorld()
    scriptConversation(w, { endAtMs: 60_000 })
    await w.clock.advance(70_000)
    await w.outcome
    expect(await w.bot.drain()).toBe(true)
    expect(w.bot.hasObjected).toBe(false)
  })
})
