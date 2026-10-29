/**
 * CAP-41 cross-boundary check: the real desktop `OperatorMeetingClient` (src/main) talking to the real Worker entry
 * over node:sqlite, with only the transport replaced. It proves the client's signature, paths and body shapes are the
 * ones the Worker accepts, and that its parsers accept the Worker's answers (winner vs standby, withdraw, delete).
 */
import { describe, expect, it } from 'vitest'
import { OperatorMeetingClient } from '../../../src/main/features/meeting-participant/client'
import { MeetingParticipantService } from '../../../src/main/features/meeting-participant/service'
import { handleRequest, type Env } from '../index'
import { meetingKit, rows } from '../meeting-claims-test-kit'
import { mintBotToken } from '../meeting-bot-token'
import { memoryStore } from '../store'
import type { InboxWriter } from '../../../src/main/features/meeting-participant/inbox'
import type { MeetingPackage } from '../../../src/shared/meeting-participant/package'
import { END_AT, SUMMARY } from '../meeting-delivery-test-kit'
import { ROUTE_BOT_SECRET as BOT_SECRET, addSeat, botRequest, seatLicense } from '../meeting-routes-test-kit'
import { TEST_ADMIN_EMAILS, TEST_INGEST_SECRET, TEST_PROMPT_KEY, TEST_VAULT_KEY } from '../test-fixtures'

const NOW = 1_725_000_000_000

function build() {
  const kit = meetingKit()
  const store = memoryStore()
  const env: Env = {
    DB: kit.db,
    OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET,
    OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
    OPERATOR_VAULT_KEY: TEST_VAULT_KEY,
    OPERATOR_SKILL_PRIVATE_KEY: '',
    ADMIN_EMAILS: TEST_ADMIN_EMAILS,
    MEETING_BOT_SECRET: BOT_SECRET
  }
  let now = NOW
  const transport = (async (url: string | URL | Request, init?: RequestInit) =>
    handleRequest(new Request(String(url), init), env, {}, { store, now })) as typeof fetch
  const seat = async (
    deviceId: string,
    settings: { meetingParticipantOptIn: boolean; meetingParticipantDelivery: 'vault' | 'email' | 'both' } = {
      meetingParticipantOptIn: true,
      meetingParticipantDelivery: 'vault'
    },
    inbox?: InboxWriter
  ) => {
    if (!(await store.getSeat(deviceId))) await addSeat({ store }, deviceId, `${deviceId}@example.test`, NOW)
    // The meeting routes accept only the per-device licence, which the desktop client signs with when its secret is one.
    const licence = await seatLicense({ store }, deviceId, NOW)
    const client = new OperatorMeetingClient(
      { baseUrl: 'https://operator.test', secret: licence, deviceId },
      transport,
      () => now
    )
    return new MeetingParticipantService({
      settings: () => settings,
      client: () => client,
      now: () => now,
      ...(inbox ? { inbox: () => inbox } : {})
    })
  }
  return { kit, store, env, seat, at: (t: number) => void (now = t), transport }
}

const request = {
  joinUrl: 'https://meet.google.com/abc-defg-hij?pwd=hunter2',
  isOrganizer: false,
  displayName: 'Ada Example'
}

describe('desktop client against the real Operator routes', () => {
  it('is refused while the org switch is off, then registers, shows standby and active, and withdraws', async () => {
    const w = build()
    await addSeat(w, 'device-ada-example-0001', 'ada.example@example.test')
    await addSeat(w, 'device-bob-example-0002', 'bob.example@example.test')
    const ada = await w.seat('device-ada-example-0001')
    expect(await ada.register(request)).toEqual({ ok: false, reason: 'org_disabled' })
    await w.store.putSetting('meetingBot', JSON.stringify({ enabled: true }), 'test', NOW)
    const reg = await ada.register(request)
    expect(reg).toMatchObject({ ok: true, role: 'standby', state: 'scheduled' })
    const bob = await w.seat('device-bob-example-0002')
    w.at(NOW + 1000)
    expect(await bob.register({ ...request, displayName: 'Bob Example' })).toMatchObject({ ok: true })
    const claims = rows<{ claim_id: string; display_name: string }>(
      w.kit.raw,
      'SELECT claim_id, display_name FROM meeting_claims ORDER BY intent_at'
    )
    expect(claims).toHaveLength(2)
    // The first intent wins when the bot acquires.
    const token = await mintBotToken(BOT_SECRET, claims[0].claim_id, NOW + 2000)
    const acq = await w.transport('https://operator.test/v1/meeting-bot/acquire', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ claimId: claims[0].claim_id, region: 'eu' })
    })
    expect(acq.status).toBe(200)
    w.at(NOW + 20_000)
    await ada.poll()
    await bob.poll()
    expect(ada.readModel()).toMatchObject({
      indicator: 'self',
      entries: [{ role: 'active', notesBy: 'Ada Example', state: 'active' }]
    })
    expect(bob.readModel()).toMatchObject({
      indicator: 'other',
      entries: [{ role: 'standby', notesBy: 'Ada Example', state: 'active' }]
    })
    const key = bob.readModel().entries[0].meetingKey
    expect(await bob.withdraw(key)).toEqual({ ok: true })
    expect(
      rows<{ status: string }>(w.kit.raw, 'SELECT status FROM meeting_claims WHERE display_name = ?', 'Bob Example')[0]
        .status
    ).toBe('released')
  })

  it('stop-and-delete from the desktop deletes the meeting for everyone and blocks re-registration', async () => {
    const w = build()
    await w.store.putSetting('meetingBot', JSON.stringify({ enabled: true }), 'test', NOW)
    for (const [d, e] of [
      ['device-ada-example-0001', 'ada'],
      ['device-bob-example-0002', 'bob'],
      ['device-carol-example-3', 'carol']
    ]) {
      await addSeat(w, d, `${e}@example.test`)
    }
    const ada = await w.seat('device-ada-example-0001')
    const bob = await w.seat('device-bob-example-0002')
    await ada.register(request)
    w.at(NOW + 1000)
    await bob.register({ ...request, displayName: 'Bob Example' })
    const key = ada.readModel().entries[0].meetingKey
    expect(await ada.deleteMeeting(key)).toEqual({ ok: true })
    expect(rows(w.kit.raw, `SELECT * FROM meeting_sessions WHERE state = 'deleted'`)).toHaveLength(1)
    w.at(NOW + 16_000)
    await bob.poll()
    // Bob's claim was revoked: the session is deleted and his status reports it.
    expect(bob.readModel().entries[0]).toMatchObject({ state: 'deleted', role: 'none' })
    const carol = await w.seat('device-carol-example-3')
    expect(await carol.register({ ...request, displayName: 'Carol Example' })).toEqual({
      ok: false,
      reason: 'meeting_objected'
    })
  })

  it('with the opt-in off the client never reaches the Operator', async () => {
    const w = build()
    let calls = 0
    const counting = (async (...args: Parameters<typeof fetch>) => {
      calls++
      return w.transport(...args)
    }) as typeof fetch
    const client = new OperatorMeetingClient(
      { baseUrl: 'https://operator.test', secret: TEST_INGEST_SECRET, deviceId: 'device-ada-example-0001' },
      counting
    )
    const svc = new MeetingParticipantService({
      settings: () => ({ meetingParticipantOptIn: false, meetingParticipantDelivery: 'vault' }),
      client: () => client,
      now: () => NOW
    })
    expect(await svc.register(request)).toEqual({ ok: false, reason: 'not_opted_in' })
    await svc.poll()
    expect(calls).toBe(0)
  })
})

class MemoryInbox implements InboxWriter {
  readonly files = new Map<string, MeetingPackage>()
  failWrites = 0
  async has(id: string) {
    return this.files.has(id)
  }
  async write(pkg: MeetingPackage) {
    if (this.failWrites > 0) {
      this.failWrites--
      throw new Error('disk full')
    }
    this.files.set(pkg.packageId, pkg)
  }
}

describe('delivery to the second-brain inbox, desktop against the real Operator routes', () => {
  async function ended() {
    const w = build()
    await w.store.putSetting('meetingBot', JSON.stringify({ enabled: true }), 'test', NOW)
    const devices = { ada: 'device-ada-example-0001', bob: 'device-bob-example-0002', cleo: 'device-cleo-example-0003' }
    await addSeat(w, devices.ada, 'ada.example@example.test')
    await addSeat(w, devices.bob, 'bob.example@example.test')
    const inboxes = { ada: new MemoryInbox(), bob: new MemoryInbox(), cleo: new MemoryInbox() }
    const ada = await w.seat(devices.ada, undefined, inboxes.ada)
    const bob = await w.seat(devices.bob, undefined, inboxes.bob)
    const cleo = await w.seat(
      devices.cleo,
      { meetingParticipantOptIn: true, meetingParticipantDelivery: 'vault' },
      inboxes.cleo
    )
    await ada.register({ ...request, displayName: 'Ada Example' })
    w.at(NOW + 1000)
    await bob.register({ ...request, displayName: 'Bob Example' })
    const claims = rows<{ claim_id: string; display_name: string }>(
      w.kit.raw,
      'SELECT claim_id, display_name FROM meeting_claims ORDER BY intent_at'
    )
    const adaClaim = claims[0].claim_id
    const t = (ms: number) => NOW + ms
    const post = (action: string, body: Record<string, unknown>, at: number) =>
      botRequest(w, action, adaClaim, body, at)
    const won = (await (await post('acquire', {}, t(2000))).json()) as { epoch: number }
    await post('in-meeting', { epoch: won.epoch }, t(3000))
    await post(
      'chunks',
      { epoch: won.epoch, seq: 0, startMs: 0, endMs: 900, text: 'Ship on the first Tuesday.' },
      t(4000)
    )
    await post('leave', { epoch: won.epoch, reason: 'meeting_ended' }, END_AT)
    return { w, ada, bob, cleo, inboxes, post }
  }

  it('files one note per enrolled participant, nothing for a non-enrolled device, and is idempotent on re-pull', async () => {
    const { w, ada, bob, cleo, inboxes, post } = await ended()
    w.at(END_AT + 60_000)
    const res = await post(
      'summary',
      { epoch: 1, title: SUMMARY.title, notes: SUMMARY.notes, markdown: SUMMARY.markdown },
      END_AT + 60_000
    )
    expect(res.status).toBe(200)
    expect(await ada.pullPackages(true)).toEqual({ filed: 1, alreadyFiled: 0, failed: 0 })
    expect(await bob.pullPackages(true)).toEqual({ filed: 1, alreadyFiled: 0, failed: 0 })
    expect(await cleo.pullPackages(true)).toEqual({ filed: 0, alreadyFiled: 0, failed: 0 })
    expect([...inboxes.ada.files.values()].map((p) => p.recipientName)).toEqual(['Ada Example'])
    expect([...inboxes.bob.files.values()].map((p) => p.recipientName)).toEqual(['Bob Example'])
    expect(inboxes.cleo.files.size).toBe(0)
    const ada1 = [...inboxes.ada.files.values()][0]
    expect(ada1.yourActionItems).toEqual([{ text: 'Send the launch checklist' }])
    expect([...inboxes.bob.files.values()][0].yourActionItems).toEqual([{ text: 'Book the review room' }])
    expect(ada1.markdown).toContain('## Transcript')
    // The server copy is gone after the ack; a re-pull finds nothing and writes nothing.
    expect(
      rows(w.kit.raw, "SELECT * FROM meeting_deliveries WHERE package_sealed IS NOT NULL AND channel = 'vault'")
    ).toHaveLength(0)
    expect(await ada.pullPackages(true)).toEqual({ filed: 0, alreadyFiled: 0, failed: 0 })
    expect(inboxes.ada.files.size).toBe(1)
  })

  it('a failed write is not acked: the package stays on the server and the next pull files it', async () => {
    const { w, ada, inboxes, post } = await ended()
    await post(
      'summary',
      { epoch: 1, title: SUMMARY.title, notes: SUMMARY.notes, markdown: SUMMARY.markdown },
      END_AT + 60_000
    )
    inboxes.ada.failWrites = 1
    w.at(END_AT + 61_000)
    expect(await ada.pullPackages(true)).toEqual({ filed: 0, alreadyFiled: 0, failed: 1 })
    expect(
      rows(
        w.kit.raw,
        "SELECT * FROM meeting_deliveries WHERE user_id = 'ada.example@example.test' AND package_sealed IS NOT NULL"
      )
    ).toHaveLength(1)
    expect(await ada.pullPackages(true)).toEqual({ filed: 1, alreadyFiled: 0, failed: 0 })
    expect(inboxes.ada.files.size).toBe(1)
  })

  it('a package past retention is never filed', async () => {
    const { w, ada, inboxes, post } = await ended()
    await post(
      'summary',
      { epoch: 1, title: SUMMARY.title, notes: SUMMARY.notes, markdown: SUMMARY.markdown },
      END_AT + 60_000
    )
    w.at(END_AT + 31 * 24 * 60 * 60 * 1000)
    expect(await ada.pullPackages(true)).toEqual({ filed: 0, alreadyFiled: 0, failed: 0 })
    expect(inboxes.ada.files.size).toBe(0)
  })
})
