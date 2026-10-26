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
import { TEST_ADMIN_EMAILS, TEST_INGEST_SECRET, TEST_PROMPT_KEY, TEST_VAULT_KEY } from '../test-fixtures'

const BOT_SECRET = 'test-only-bot-secret-0000000000000002'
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
  const seat = (deviceId: string, settings = { meetingParticipantOptIn: true, meetingParticipantDelivery: 'vault' as const }) => {
    const client = new OperatorMeetingClient({ baseUrl: 'https://operator.test', secret: TEST_INGEST_SECRET, deviceId }, transport, () => now)
    return new MeetingParticipantService({ settings: () => settings, client: () => client, now: () => now })
  }
  return { kit, store, env, seat, at: (t: number) => void (now = t), transport }
}

const request = { joinUrl: 'https://meet.google.com/abc-defg-hij?pwd=hunter2', isOrganizer: false, displayName: 'Ada Example' }

describe('desktop client against the real Operator routes', () => {
  it('is refused while the org switch is off, then registers, shows standby and active, and withdraws', async () => {
    const w = build()
    const ada = w.seat('device-ada-example-0001')
    expect(await ada.register(request)).toEqual({ ok: false, reason: 'org_disabled' })
    await w.store.putSetting('meetingBot', JSON.stringify({ enabled: true }), 'test', NOW)
    const reg = await ada.register(request)
    expect(reg).toMatchObject({ ok: true, role: 'standby', state: 'scheduled' })
    const bob = w.seat('device-bob-example-0002')
    w.at(NOW + 1000)
    expect(await bob.register({ ...request, displayName: 'Bob Example' })).toMatchObject({ ok: true })
    const claims = rows<{ claim_id: string; display_name: string }>(w.kit.raw, 'SELECT claim_id, display_name FROM meeting_claims ORDER BY intent_at')
    expect(claims).toHaveLength(2)
    // The first intent wins when the bot acquires.
    const token = await mintBotToken(BOT_SECRET, claims[0].claim_id, NOW + 2000)
    const acq = await w.transport('https://operator.test/v1/meeting-bot/acquire', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ claimId: claims[0].claim_id })
    })
    expect(acq.status).toBe(200)
    w.at(NOW + 20_000)
    await ada.poll()
    await bob.poll()
    expect(ada.readModel()).toMatchObject({ indicator: 'self', entries: [{ role: 'active', notesBy: 'Ada Example', state: 'active' }] })
    expect(bob.readModel()).toMatchObject({ indicator: 'other', entries: [{ role: 'standby', notesBy: 'Ada Example', state: 'active' }] })
    const key = bob.readModel().entries[0].meetingKey
    expect(await bob.withdraw(key)).toEqual({ ok: true })
    expect(rows<{ status: string }>(w.kit.raw, 'SELECT status FROM meeting_claims WHERE display_name = ?', 'Bob Example')[0].status).toBe('released')
  })

  it('stop-and-delete from the desktop deletes the meeting for everyone and blocks re-registration', async () => {
    const w = build()
    await w.store.putSetting('meetingBot', JSON.stringify({ enabled: true }), 'test', NOW)
    const ada = w.seat('device-ada-example-0001')
    const bob = w.seat('device-bob-example-0002')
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
    const carol = w.seat('device-carol-example-3')
    expect(await carol.register({ ...request, displayName: 'Carol Example' })).toEqual({ ok: false, reason: 'meeting_objected' })
  })

  it('with the opt-in off the client never reaches the Operator', async () => {
    const w = build()
    let calls = 0
    const counting = (async (...args: Parameters<typeof fetch>) => {
      calls++
      return w.transport(...args)
    }) as typeof fetch
    const client = new OperatorMeetingClient({ baseUrl: 'https://operator.test', secret: TEST_INGEST_SECRET, deviceId: 'device-ada-example-0001' }, counting)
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
