/**
 * CAP41-H1 G1 (server side): POST /v1/meeting-bot/objection is authorised by the bot claim token alone. It deletes for
 * ANY claim of the session, fenced or not, is idempotent, and leaves the tombstone: no standby acquire, no re-intent.
 */
import { describe, expect, it } from 'vitest'
import { rows } from '../meeting-claims-test-kit'
import { botRequest, enableOrgSwitch, routeWorld, seatRequest, ROUTE_NOW as NOW } from '../meeting-routes-test-kit'

const MEET = 'https://meet.google.com/abc-defg-hij'
const intent = { joinUrl: MEET, isOrganizer: false, optIn: true, delivery: 'vault', displayName: 'Ada Example' }
type Json = Record<string, any>

async function twoClaims() {
  const w = routeWorld()
  await enableOrgSwitch(w)
  const a = (await (
    await seatRequest(w, 'POST', '/v1/meetings/intent', 'device-ada-0000000001', intent, NOW)
  ).json()) as Json
  const b = (await (
    await seatRequest(w, 'POST', '/v1/meetings/intent', 'device-bob-0000000002', intent, NOW + 1000)
  ).json()) as Json
  return { w, ada: a.claimId as string, bob: b.claimId as string }
}

/** Ada holds epoch 1, her lease lapses, Bob takes epoch 2 and stores a chunk: Ada is now a fenced bot. */
async function fencedAda() {
  const base = await twoClaims()
  const { w, ada, bob } = base
  const first = (await (await botRequest(w, 'acquire', ada, {}, NOW + 2000)).json()) as Json
  expect(first.epoch).toBe(1)
  const later = NOW + 90_000
  const second = (await (await botRequest(w, 'acquire', bob, {}, later)).json()) as Json
  expect(second.epoch).toBe(2)
  await botRequest(
    w,
    'chunks',
    bob,
    { epoch: 2, seq: 0, startMs: 0, endMs: 500, text: 'Synthetic tone.' },
    later + 1000
  )
  expect(rows(w.kit.raw, 'SELECT * FROM meeting_transcript_chunks')).toHaveLength(1)
  return { ...base, later }
}

describe('G1 unfenced objection', () => {
  it('a fenced (replaced) bot objection still deletes everything and tombstones the session', async () => {
    const { w, ada, later } = await fencedAda()
    const res = await botRequest(w, 'objection', ada, { epoch: 1, kind: 'chat' }, later + 2000)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, alreadyDeleted: false })
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_transcript_chunks')).toHaveLength(0)
    expect(rows(w.kit.raw, 'SELECT state, join_url_sealed FROM meeting_sessions')).toEqual([
      { state: 'deleted', join_url_sealed: null }
    ])
    expect(rows(w.kit.raw, "SELECT status FROM meeting_claims WHERE status <> 'revoked'")).toHaveLength(0)
    expect(rows(w.kit.raw, "SELECT event FROM meeting_audit WHERE event IN ('objection','delete')").length).toBe(2)
  })

  it('works with no epoch, an epoch ahead of the lease, or after the lease changed; a repeat is ok and changes nothing', async () => {
    const { w, ada, bob, later } = await fencedAda()
    const noEpoch = await botRequest(w, 'objection', bob, { kind: 'host_removed' }, later + 2000)
    expect(noEpoch.status).toBe(200)
    const before = rows(w.kit.raw, 'SELECT * FROM meeting_audit').length
    for (const body of [{ kind: 'chat' }, { epoch: 99, kind: 'chat' }, { epoch: 1, kind: 'chat' }]) {
      const again = await botRequest(w, 'objection', ada, body, later + 3000)
      expect(again.status).toBe(200)
      expect(await again.json()).toMatchObject({ ok: true, alreadyDeleted: true })
    }
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_audit')).toHaveLength(before)
  })

  it('the standby cannot acquire afterwards and a re-intent is refused (no rejoin)', async () => {
    const { w, ada, bob, later } = await fencedAda()
    await botRequest(w, 'objection', ada, { epoch: 1, kind: 'chat' }, later + 2000)
    const acquire = await botRequest(w, 'acquire', bob, {}, later + 3000)
    expect(acquire.status).toBeGreaterThanOrEqual(400)
    expect(rows(w.kit.raw, "SELECT state FROM meeting_sessions WHERE state = 'deleted'")).toHaveLength(1)
    const reintent = await seatRequest(w, 'POST', '/v1/meetings/intent', 'device-cleo-0000000003', intent, later + 4000)
    expect(reintent.status).toBe(409)
    expect(await reintent.json()).toMatchObject({ reason: 'meeting_objected' })
  })

  it('still needs a valid bot token for the claim, and a malformed kind is refused', async () => {
    const { w, ada, bob, later } = await fencedAda()
    expect((await botRequest(w, 'objection', ada, { kind: 'chat' }, later, null)).status).toBe(401)
    expect((await botRequest(w, 'objection', ada, { kind: 'nope' }, later)).status).toBe(400)
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_transcript_chunks')).toHaveLength(1)
    expect(bob).toBeTruthy()
  })
})
