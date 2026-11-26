import { describe, expect, it, vi } from 'vitest'
import type { MeetingPackage } from '@shared/meeting-participant/package'
import type { ClientOutcome, OperatorMeetingClient } from './client'
import type { InboxWriter } from './inbox'
import { PKG_ID_1, PKG_ID_2, PKG_KEY, samplePackage } from './__fixtures__/package-fixtures'
import {
  MeetingParticipantService,
  PACKAGE_PULL_MS,
  PACKAGE_SHELVE_MS,
  type MeetingParticipantSettingsView
} from './service'

/** An in-memory inbox with scriptable failures; records every write. */
class MemoryInbox implements InboxWriter {
  readonly files = new Map<string, MeetingPackage>()
  writes = 0
  failWrites = 0
  silentlyDropWrites = false
  async has(id: string) {
    return this.files.has(id)
  }
  async write(pkg: MeetingPackage) {
    this.writes++
    if (this.failWrites > 0) {
      this.failWrites--
      throw new Error('disk full')
    }
    if (this.silentlyDropWrites) return
    if (!this.files.has(pkg.packageId)) this.files.set(pkg.packageId, pkg)
  }
}

function setup(over: Partial<MeetingParticipantSettingsView> = {}) {
  let now = 1_800_000_000_000
  const settings: MeetingParticipantSettingsView = {
    meetingParticipantOptIn: true,
    meetingParticipantDelivery: 'vault',
    ...over
  }
  const server = new Map<string, MeetingPackage>([[PKG_ID_1, samplePackage()]])
  const calls: string[] = []
  let ackFails = 0
  let listFails = 0
  const ok = <T>(data: T): ClientOutcome<T> => ({ kind: 'ok', data })
  const client = {
    listPackages: vi.fn(async () => {
      calls.push('list')
      if (listFails > 0) {
        listFails--
        return { kind: 'unavailable' } as ClientOutcome<never>
      }
      return ok({
        ok: true as const,
        packages: [...server.keys()].map((packageId) => ({ packageId, meetingKey: PKG_KEY, createdAt: 1 }))
      })
    }),
    fetchPackage: vi.fn(async (id: string): Promise<ClientOutcome<MeetingPackage>> => {
      calls.push(`fetch:${id.slice(0, 1)}`)
      const p = server.get(id)
      return p ? ok(p) : { kind: 'gone' }
    }),
    ackPackage: vi.fn(async (id: string): Promise<ClientOutcome<{ ok: true; alreadyAcked: boolean }>> => {
      calls.push(`ack:${id.slice(0, 1)}`)
      if (ackFails > 0) {
        ackFails--
        return { kind: 'unavailable' }
      }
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
  return {
    service,
    client,
    inbox,
    server,
    calls,
    settings,
    advance: (ms: number) => void (now += ms),
    failAcks: (n: number) => void (ackFails = n),
    failLists: (n: number) => void (listFails = n)
  }
}

describe('package pull', () => {
  it('files a package into the inbox once, then acks it', async () => {
    const t = setup()
    expect(await t.service.pullPackages()).toEqual({ filed: 1, alreadyFiled: 0, failed: 0 })
    expect(t.inbox.files.get(PKG_ID_1)?.title).toBe('Launch sync')
    expect(t.calls).toEqual(['list', 'fetch:a', 'ack:a'])
    expect(t.server.size).toBe(0)
  })

  it('never acks before the write, and a failed write leaves the package for a retry', async () => {
    const t = setup()
    t.inbox.failWrites = 1
    expect(await t.service.pullPackages(true)).toEqual({ filed: 0, alreadyFiled: 0, failed: 1 })
    expect(t.client.ackPackage).not.toHaveBeenCalled()
    expect(t.server.size).toBe(1)
    expect(await t.service.pullPackages(true)).toEqual({ filed: 1, alreadyFiled: 0, failed: 0 })
    expect(t.inbox.writes).toBe(2)
    expect(t.inbox.files.size).toBe(1)
    expect(t.server.size).toBe(0)
  })

  it('does not ack a write that did not land (the note is not there afterwards)', async () => {
    const t = setup()
    t.inbox.silentlyDropWrites = true
    expect(await t.service.pullPackages(true)).toMatchObject({ failed: 1 })
    expect(t.client.ackPackage).not.toHaveBeenCalled()
  })

  it('is idempotent: a lost ack makes the next pull ack without writing a second note', async () => {
    const t = setup()
    t.failAcks(1)
    expect(await t.service.pullPackages(true)).toMatchObject({ filed: 0, failed: 1 })
    expect(t.inbox.writes).toBe(1)
    expect(await t.service.pullPackages(true)).toEqual({ filed: 0, alreadyFiled: 1, failed: 0 })
    expect(t.inbox.writes).toBe(1)
    expect(t.inbox.files.size).toBe(1)
    expect(await t.service.pullPackages(true)).toEqual({ filed: 0, alreadyFiled: 0, failed: 0 })
  })

  it('files several packages and keeps going past one failure', async () => {
    const t = setup()
    t.server.set(PKG_ID_2, samplePackage({ packageId: PKG_ID_2, title: 'Second' }))
    t.inbox.failWrites = 1
    const r = await t.service.pullPackages(true)
    expect(r).toEqual({ filed: 1, alreadyFiled: 0, failed: 1 })
    expect(t.inbox.files.size).toBe(1)
  })

  it('does nothing without the opt-in: no request is made', async () => {
    const t = setup({ meetingParticipantOptIn: false })
    expect(await t.service.pullPackages(true)).toBeNull()
    await t.service.poll()
    expect(t.client.listPackages).not.toHaveBeenCalled()
    expect(t.inbox.writes).toBe(0)
  })

  it('does nothing when the seat has no inbox destination', async () => {
    const t = setup()
    const service = new MeetingParticipantService({
      settings: () => t.settings,
      client: () => t.client as unknown as OperatorMeetingClient,
      now: () => 0
    })
    expect(await service.pullPackages(true)).toBeNull()
    expect(t.client.listPackages).not.toHaveBeenCalled()
  })

  it('poll pulls on the scheduler at most once a minute and backs off while the Operator is unreachable', async () => {
    const t = setup()
    await t.service.poll()
    expect(t.client.listPackages).toHaveBeenCalledTimes(1)
    t.server.set(PKG_ID_2, samplePackage({ packageId: PKG_ID_2 }))
    t.advance(15_000)
    await t.service.poll()
    expect(t.client.listPackages).toHaveBeenCalledTimes(1)
    t.advance(PACKAGE_PULL_MS)
    t.failLists(1)
    await t.service.poll()
    expect(t.client.listPackages).toHaveBeenCalledTimes(2)
    t.advance(PACKAGE_PULL_MS)
    await t.service.poll()
    expect(t.client.listPackages).toHaveBeenCalledTimes(2) // backed off to 2 minutes
    t.advance(PACKAGE_PULL_MS)
    await t.service.poll()
    expect(t.client.listPackages).toHaveBeenCalledTimes(3)
    expect(t.inbox.files.size).toBe(2)
  })

  it('stops retrying a package that keeps failing; a reset clears the shelf', async () => {
    const t = setup()
    t.inbox.failWrites = 99
    for (let i = 0; i < 7; i++) await t.service.pullPackages(true)
    expect(t.inbox.writes).toBe(5)
    t.service.reset()
    t.inbox.failWrites = 0
    expect(await t.service.pullPackages(true)).toMatchObject({ filed: 1 })
  })

  it('a package that disappears between list and fetch counts as handled', async () => {
    const t = setup()
    t.client.fetchPackage.mockResolvedValueOnce({ kind: 'gone' })
    expect(await t.service.pullPackages(true)).toEqual({ filed: 0, alreadyFiled: 1, failed: 0 })
  })

  it('tries a shelved package again after the cooldown, not before', async () => {
    const t = setup()
    t.inbox.failWrites = 99
    for (let i = 0; i < 7; i++) await t.service.pullPackages(true)
    expect(t.inbox.writes).toBe(5)
    t.inbox.failWrites = 0
    t.advance(PACKAGE_SHELVE_MS - 1)
    expect(await t.service.pullPackages(true)).toMatchObject({ filed: 0 })
    expect(t.inbox.writes).toBe(5)
    t.advance(1)
    expect(await t.service.pullPackages(true)).toMatchObject({ filed: 1 })
    expect(t.client.ackPackage).toHaveBeenCalledWith(PKG_ID_1)
    expect(t.server.size).toBe(0)
  })
})
