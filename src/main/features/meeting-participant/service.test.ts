import { MEETING_PARTICIPANT_IDENTITY_MESSAGE } from '@shared/meeting-participant/ipc'
import { describe, expect, it, vi } from 'vitest'
import type { ClientOutcome } from './client'
import type { OperatorMeetingClient } from './client'
import {
  ENDED_KEEP_MS,
  MeetingParticipantService,
  STATUS_POLL_MS,
  type MeetingParticipantSettingsView
} from './service'

const KEY_A = `m1:${'A'.repeat(43)}`
const KEY_B = `m1:${'B'.repeat(43)}`
const request = { joinUrl: 'https://meet.google.com/abc-defg-hij', isOrganizer: false, displayName: 'Ada Example' }

type Status = {
  ok: true
  role: 'active' | 'standby' | 'none'
  notesBy: string | null
  state: 'scheduled' | 'active' | 'ended' | 'deleted' | null
  gaps: number
  disabled: 'kill_switch' | 'org_disabled' | null
}

function setup(over: Partial<MeetingParticipantSettingsView> = {}) {
  let now = 1_800_000_000_000
  const settings: MeetingParticipantSettingsView = {
    meetingParticipantOptIn: true,
    meetingParticipantDelivery: 'vault',
    ...over
  }
  let claimN = 0
  const keys = [KEY_A, KEY_B]
  const statuses = new Map<string, ClientOutcome<Status>>()
  const client = {
    intent: vi.fn(async (): Promise<ClientOutcome<unknown>> => {
      const n = claimN++
      return {
        kind: 'ok',
        data: {
          ok: true,
          claimId: `claim-000${n}-abcd`,
          meetingKey: keys[n] ?? KEY_A,
          role: 'standby',
          state: 'scheduled'
        }
      }
    }),
    status: vi.fn(async (id: string): Promise<ClientOutcome<Status>> => statuses.get(id) ?? { kind: 'unavailable' }),
    withdraw: vi.fn(async (): Promise<ClientOutcome<{ ok: true }>> => ({ kind: 'ok', data: { ok: true } })),
    deleteMeeting: vi.fn(async (): Promise<ClientOutcome<{ ok: true }>> => ({ kind: 'ok', data: { ok: true } }))
  }
  let connected = true
  const service = new MeetingParticipantService({
    settings: () => settings,
    client: () => (connected ? (client as unknown as OperatorMeetingClient) : null),
    now: () => now
  })
  return {
    service,
    client,
    settings,
    statuses,
    advance: (ms: number) => void (now += ms),
    disconnect: () => void (connected = false)
  }
}

const ok = (s: Partial<Status>): ClientOutcome<Status> => ({
  kind: 'ok',
  data: { ok: true, role: 'standby', notesBy: null, state: 'active', gaps: 0, disabled: null, ...s }
})

describe('MeetingParticipantService', () => {
  it('is off by default: no opt-in means no request, ever', async () => {
    const t = setup({ meetingParticipantOptIn: false })
    expect(await t.service.register(request)).toEqual({ ok: false, reason: 'not_opted_in' })
    await t.service.poll()
    expect(t.client.intent).not.toHaveBeenCalled()
    expect(t.client.status).not.toHaveBeenCalled()
    expect(t.service.readModel()).toEqual({
      optedIn: false,
      available: true,
      indicator: 'none',
      identityRequired: false,
      entries: []
    })
  })

  it('registers with the opt-in and delivery from settings, never from the caller', async () => {
    const t = setup({ meetingParticipantDelivery: 'both' })
    const out = await t.service.register({ ...request })
    expect(out).toEqual({ ok: true, meetingKey: KEY_A, role: 'standby', state: 'scheduled' })
    expect(t.client.intent).toHaveBeenCalledWith({ ...request, optIn: true, delivery: 'both' })
    const model = t.service.readModel()
    expect(model.entries).toHaveLength(1)
    expect(JSON.stringify(model)).not.toMatch(/abc-defg-hij|claim-000/)
  })

  it('refuses a link that is not a supported meeting before any request is made', async () => {
    const t = setup()
    expect(await t.service.register({ ...request, joinUrl: 'https://evil.example/j/123456789?pwd=hunter2' })).toEqual({
      ok: false,
      reason: 'invalid'
    })
    expect(await t.service.register({ ...request, joinUrl: 'not a url' })).toEqual({ ok: false, reason: 'invalid' })
    expect(t.client.intent).not.toHaveBeenCalled()
  })

  it('reports refusals and an unmanaged seat without tracking anything', async () => {
    const t = setup()
    t.client.intent.mockResolvedValueOnce({ kind: 'refused', reason: 'org_disabled' })
    expect(await t.service.register(request)).toEqual({ ok: false, reason: 'org_disabled' })
    t.client.intent.mockResolvedValueOnce({ kind: 'unavailable' })
    expect(await t.service.register(request)).toEqual({ ok: false, reason: 'unavailable' })
    t.disconnect()
    expect(await t.service.register(request)).toEqual({ ok: false, reason: 'unavailable' })
    expect(t.service.readModel()).toMatchObject({ available: false, entries: [] })
  })

  it('polls on its cadence and shows the winner versus the standby indicator', async () => {
    const t = setup()
    await t.service.register(request)
    await t.service.poll()
    expect(t.client.status).not.toHaveBeenCalled()
    t.advance(STATUS_POLL_MS)
    t.statuses.set('claim-0000-abcd', ok({ role: 'standby', notesBy: 'Bob Example' }))
    await t.service.poll()
    expect(t.service.readModel()).toMatchObject({
      indicator: 'other',
      entries: [{ meetingKey: KEY_A, role: 'standby', notesBy: 'Bob Example', state: 'active', stale: false }]
    })
    t.advance(STATUS_POLL_MS)
    t.statuses.set('claim-0000-abcd', ok({ role: 'active', notesBy: 'Ada Example', gaps: 1 }))
    await t.service.poll()
    expect(t.service.readModel()).toMatchObject({ indicator: 'self', entries: [{ role: 'active', gaps: 1 }] })
  })

  it('keeps the last known values and backs off when the Operator is unreachable', async () => {
    const t = setup()
    await t.service.register(request)
    t.advance(STATUS_POLL_MS)
    t.statuses.set('claim-0000-abcd', ok({ role: 'active', notesBy: 'Ada Example' }))
    await t.service.poll()
    t.statuses.set('claim-0000-abcd', { kind: 'unavailable' })
    t.advance(STATUS_POLL_MS)
    await t.service.poll()
    expect(t.service.readModel().entries[0]).toMatchObject({ role: 'active', stale: true })
    t.advance(STATUS_POLL_MS)
    await t.service.poll()
    expect(t.client.status).toHaveBeenCalledTimes(2)
    t.advance(STATUS_POLL_MS * 4)
    t.statuses.set('claim-0000-abcd', ok({ role: 'active', notesBy: 'Ada Example' }))
    await t.service.poll()
    expect(t.service.readModel().entries[0]).toMatchObject({ stale: false })
  })

  it('forgets a meeting once it ended, after a short keep window, and on an unknown claim', async () => {
    const t = setup()
    await t.service.register(request)
    t.advance(STATUS_POLL_MS)
    t.statuses.set('claim-0000-abcd', ok({ role: 'none', state: 'ended' }))
    await t.service.poll()
    expect(t.service.readModel().indicator).toBe('none')
    expect(t.service.readModel().entries).toHaveLength(1)
    t.advance(ENDED_KEEP_MS)
    await t.service.poll()
    expect(t.service.readModel().entries).toHaveLength(0)
    await t.service.register(request)
    t.advance(STATUS_POLL_MS)
    t.statuses.set('claim-0001-abcd', { kind: 'gone' })
    await t.service.poll()
    expect(t.service.readModel().entries).toHaveLength(0)
  })

  it('withdraw and delete act on the tracked claim only', async () => {
    const t = setup()
    expect(await t.service.withdraw(KEY_A)).toEqual({ ok: false, reason: 'unknown_meeting' })
    await t.service.register(request)
    expect(await t.service.deleteMeeting(KEY_A)).toEqual({ ok: true })
    expect(t.client.deleteMeeting).toHaveBeenCalledWith('claim-0000-abcd')
    expect(t.service.readModel().entries[0]).toMatchObject({ state: 'deleted', role: 'none', notesBy: null })
    await t.service.register(request)
    expect(await t.service.withdraw(KEY_B)).toEqual({ ok: true })
    expect(t.client.withdraw).toHaveBeenCalledWith('claim-0001-abcd')
    t.client.withdraw.mockResolvedValueOnce({ kind: 'unavailable' })
    expect(await t.service.withdraw(KEY_A)).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('turning the opt-in off withdraws everything tracked on the next poll', async () => {
    const t = setup()
    await t.service.register(request)
    await t.service.register(request)
    t.settings.meetingParticipantOptIn = false
    await t.service.poll()
    expect(t.client.withdraw).toHaveBeenCalledTimes(2)
    expect(t.service.readModel()).toMatchObject({ optedIn: false, entries: [] })
    await t.service.poll()
    expect(t.client.withdraw).toHaveBeenCalledTimes(2)
  })

  it('caps the number of tracked meetings', async () => {
    const t = setup()
    let n = 0
    t.client.intent.mockImplementation(async () => ({
      kind: 'ok',
      data: {
        ok: true,
        claimId: `claim-${String(n).padStart(4, '0')}-abcd`,
        meetingKey: `m1:${String(n++).padStart(43, 'C')}`,
        role: 'standby',
        state: 'scheduled'
      }
    }))
    for (let i = 0; i < 20; i++) expect((await t.service.register(request)).ok).toBe(true)
    expect(await t.service.register(request)).toEqual({ ok: false, reason: 'quota' })
  })

  it('T-13: an unverified seat is refused with a typed state the UI can show, and the state clears once signed in', async () => {
    const t = setup()
    t.client.intent.mockResolvedValueOnce({ kind: 'refused', reason: 'identity_unverified' })
    expect(await t.service.register(request)).toEqual({ ok: false, reason: 'identity_unverified' })
    expect(t.service.readModel()).toMatchObject({ optedIn: true, identityRequired: true, entries: [] })
    expect(MEETING_PARTICIPANT_IDENTITY_MESSAGE).toBe('Sign in with your company account to use the note-taker')
    // Signed in: the next registration goes through and the notice is gone. Opt-in stays what the setting says.
    expect(await t.service.register(request)).toMatchObject({ ok: true })
    expect(t.service.readModel().identityRequired).toBe(false)
  })

  it('T-13: a status poll that loses the verified identity raises the same state, and recovering clears it', async () => {
    const t = setup()
    await t.service.register(request)
    t.statuses.set('claim-0000-abcd', { kind: 'refused', reason: 'identity_unverified' })
    t.advance(STATUS_POLL_MS)
    await t.service.poll()
    expect(t.service.readModel()).toMatchObject({ identityRequired: true })
    t.statuses.set('claim-0000-abcd', ok({ role: 'standby' }))
    t.advance(STATUS_POLL_MS * 40)
    await t.service.poll()
    expect(t.service.readModel().identityRequired).toBe(false)
  })

  it('T-13: opt-in stays off by default and an unverified seat sends nothing when it is off', async () => {
    const t = setup({ meetingParticipantOptIn: false })
    expect(await t.service.register(request)).toEqual({ ok: false, reason: 'not_opted_in' })
    expect(t.service.readModel().identityRequired).toBe(false)
  })
})
