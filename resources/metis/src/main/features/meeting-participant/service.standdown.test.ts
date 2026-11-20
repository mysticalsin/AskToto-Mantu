import type { OwnerSessionRevokeReason } from '@shared/contracts/owner-session'
import type { MeetingPackage } from '@shared/meeting-participant/package'
import { describe, expect, it, vi } from 'vitest'
import type { ClientOutcome, OperatorMeetingClient } from './client'
import type { InboxWriter } from './inbox'
import { PKG_ID_1, PKG_KEY, samplePackage } from './__fixtures__/package-fixtures'
import {
  bindStandDownToOwnerSession,
  MeetingParticipantService,
  STATUS_POLL_MS,
  type MeetingParticipantSettingsView
} from './service'

const KEY_A = `m1:${'A'.repeat(43)}`
const request = { joinUrl: 'https://meet.google.com/abc-defg-hij', isOrganizer: false, displayName: 'Ada Example' }

type Status = {
  ok: true
  role: 'active' | 'standby' | 'none'
  notesBy: string | null
  state: 'scheduled' | 'active' | 'ended' | 'deleted' | null
  gaps: number
  disabled: 'kill_switch' | 'org_disabled' | null
}

const okStatus: ClientOutcome<Status> = {
  kind: 'ok',
  data: { ok: true, role: 'standby', notesBy: null, state: 'active', gaps: 0, disabled: null }
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

/** An in-memory inbox with scriptable failures; records every write. */
class MemoryInbox implements InboxWriter {
  readonly files = new Map<string, MeetingPackage>()
  writes = 0
  failWrites = 0
  async has(id: string) {
    return this.files.has(id)
  }
  async write(pkg: MeetingPackage) {
    this.writes++
    if (this.failWrites > 0) {
      this.failWrites--
      throw new Error('disk full')
    }
    if (!this.files.has(pkg.packageId)) this.files.set(pkg.packageId, pkg)
  }
}

function setup() {
  let now = 1_800_000_000_000
  const settings: MeetingParticipantSettingsView = {
    meetingParticipantOptIn: true,
    meetingParticipantDelivery: 'vault'
  }
  const server = new Map<string, MeetingPackage>([[PKG_ID_1, samplePackage()]])
  const ok = <T>(data: T): ClientOutcome<T> => ({ kind: 'ok', data })
  const client = {
    intent: vi.fn(
      async (): Promise<ClientOutcome<unknown>> =>
        ok({ ok: true, claimId: 'claim-0000-abcd', meetingKey: KEY_A, role: 'standby', state: 'scheduled' })
    ),
    status: vi.fn(async (): Promise<ClientOutcome<Status>> => okStatus),
    withdraw: vi.fn(async (): Promise<ClientOutcome<{ ok: true }>> => ok({ ok: true })),
    listPackages: vi.fn(async () =>
      ok({
        ok: true as const,
        packages: [...server.keys()].map((packageId) => ({ packageId, meetingKey: PKG_KEY, createdAt: 1 }))
      })
    ),
    fetchPackage: vi.fn(async (id: string): Promise<ClientOutcome<MeetingPackage>> => {
      const p = server.get(id)
      return p ? ok(p) : { kind: 'gone' }
    }),
    ackPackage: vi.fn(async (id: string): Promise<ClientOutcome<{ ok: true; alreadyAcked: boolean }>> => {
      server.delete(id)
      return ok({ ok: true, alreadyAcked: false })
    })
  }
  const inbox = new MemoryInbox()
  const service = new MeetingParticipantService({
    settings: () => settings,
    client: () => client as unknown as OperatorMeetingClient,
    now: () => now,
    inbox: () => inbox
  })
  return { service, client, inbox, server, advance: (ms: number) => void (now += ms) }
}

describe('meeting participant stand-down', () => {
  it('a sign-out or an account change withdraws the tracked claim and forgets the owner; other revocations do not', async () => {
    const t = setup()
    expect((await t.service.register(request)).ok).toBe(true)
    t.client.intent.mockResolvedValueOnce({ kind: 'refused', reason: 'identity_unverified' })
    await t.service.register({ ...request, joinUrl: request.joinUrl })
    expect(t.service.readModel().identityRequired).toBe(true)

    let fire!: (reason: OwnerSessionRevokeReason) => void
    bindStandDownToOwnerSession(t.service, {
      onRevoked: (cb) => {
        fire = (reason) => cb({}, reason)
        return () => undefined
      }
    })

    fire('lock-screen')
    fire('suspend')
    fire('quit')
    fire('renderer-reset')
    await flush()
    expect(t.client.withdraw).not.toHaveBeenCalled()
    expect(t.service.readModel().entries).toHaveLength(1)

    fire('sign-out')
    await flush()
    expect(t.client.withdraw).toHaveBeenCalledWith('claim-0000-abcd')
    expect(t.service.readModel().entries).toEqual([])
    expect(t.service.readModel().identityRequired).toBe(false)

    fire('auth-changed')
    await flush()
    expect(t.client.withdraw).toHaveBeenCalledTimes(1)
  })

  it('a poll pass in flight when the owner stands down stops before pulling packages', async () => {
    const t = setup()
    await t.service.register(request)
    t.advance(STATUS_POLL_MS)
    let release!: () => void
    t.client.status.mockImplementationOnce(
      () =>
        new Promise<ClientOutcome<Status>>((resolve) => {
          release = () => resolve(okStatus)
        })
    )
    const pass = t.service.poll()
    await flush()
    await t.service.standDown()
    release()
    await pass
    expect(t.client.withdraw).toHaveBeenCalledWith('claim-0000-abcd')
    expect(t.client.listPackages).not.toHaveBeenCalled()
    expect(t.inbox.writes).toBe(0)
    expect(t.service.readModel().entries).toEqual([])
  })

  it('standing down forgets the shelved packages', async () => {
    const t = setup()
    t.inbox.failWrites = 99
    for (let i = 0; i < 6; i++) await t.service.pullPackages(true)
    expect(t.inbox.writes).toBe(5)
    await t.service.standDown()
    t.inbox.failWrites = 0
    expect(await t.service.pullPackages(true)).toMatchObject({ filed: 1 })
    expect(t.client.ackPackage).toHaveBeenCalledWith(PKG_ID_1)
  })
})
