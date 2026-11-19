import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { composeBrief, type CoachBrief } from '@shared/live-coach/brief'
import type { SealedScope } from '../../infra/storage/sealed-scoped-store'
import { createBriefCache, createBriefCacheStore } from './brief-cache-store'

const PID = 'a1'.repeat(12)
const OWNER: SealedScope = { partitionId: PID, ownerKey: 'a'.repeat(64), tenantKey: 'b'.repeat(64) }
const OTHER: SealedScope = { ...OWNER, ownerKey: 'c'.repeat(64) }
const seal = (plain: string): Buffer => Buffer.from(plain, 'utf8')
const open = (sealed: Buffer): string => sealed.toString('utf8')
const T0 = 1_700_000_000_000
const G = 'ok:none'

const brief = (key: string, at = T0): CoachBrief =>
  composeBrief(
    {
      meetingKey: key,
      company: 'Acme Corp',
      lastMeeting: { text: 'Acme kickoff', source: 'Acme kickoff', date: '2026-11-10' },
      commitments: [],
      people: [],
      objections: []
    },
    at
  )

function memory(scope: () => SealedScope | null) {
  const clock = { now: T0 }
  const files = new Map<string, Buffer>()
  const store = createBriefCacheStore({
    io: { read: async (pid) => files.get(pid) ?? null, write: async (pid, data) => void files.set(pid, data) },
    seal,
    open,
    scope,
    now: () => clock.now
  })
  return { store, files, clock }
}

describe('brief cache store', () => {
  it('returns a saved brief while it is fresh and nothing after that', async () => {
    const { store, clock } = memory(() => OWNER)
    await store.put(brief('1'), G)
    expect((await store.get('1', 60_000, G))?.company).toBe('Acme Corp')
    clock.now = T0 + 60_001
    expect(await store.get('1', 60_000, G)).toBeNull()
    expect(await store.get('2', 60_000, G)).toBeNull()
  })

  it('returns the brief itself, with nothing of the guard in it', async () => {
    const { store } = memory(() => OWNER)
    await store.put(brief('1'), G)
    expect(await store.get('1', 60_000, G)).toEqual(brief('1'))
  })

  it('a brief saved under another guard, or under none, is not returned', async () => {
    const { store, files } = memory(() => OWNER)
    await store.put(brief('1'), G)
    expect(await store.get('1', 60_000, 'ok:changed')).toBeNull()
    expect(await store.get('1', 60_000, G)).not.toBeNull()
    expect([...files.values()][0]?.toString('utf8')).toContain(G)
  })

  it('a newer brief for the same meeting replaces the older one', async () => {
    const { store } = memory(() => OWNER)
    await store.put(brief('1'), G)
    await store.put({ ...brief('1'), company: 'Renamed Corp' }, G)
    expect((await store.get('1', 60_000, G))?.company).toBe('Renamed Corp')
  })

  it('is sealed on disk: the plain text is not in the stored bytes', async () => {
    const files = new Map<string, Buffer>()
    const sealing = createBriefCacheStore({
      io: { read: async (pid) => files.get(pid) ?? null, write: async (pid, data) => void files.set(pid, data) },
      seal: (plain) => Buffer.from(plain, 'utf8').reverse(),
      open: (sealed) => Buffer.from(sealed).reverse().toString('utf8'),
      scope: () => OWNER,
      now: () => T0
    })
    await sealing.put(brief('1'), G)
    expect(files.size).toBe(1)
    expect([...files.values()][0]?.toString('utf8')).not.toContain('Acme')
    expect((await sealing.get('1', 60_000, G))?.company).toBe('Acme Corp')
  })

  it('another owner on the same partition reads nothing and overwrites nothing', async () => {
    let scope: SealedScope | null = OWNER
    const { store, files } = memory(() => scope)
    await store.put(brief('1'), G)
    expect(files.size).toBe(1)
    const before = Buffer.from([...files.values()][0] ?? '')
    scope = OTHER
    expect(await store.get('1', 60_000, G)).toBeNull()
    await store.put(brief('2'), G)
    expect([...files.values()][0]?.equals(before)).toBe(true)
  })

  it('a save for the owner the build started under is refused once another owner is in force', async () => {
    const { store, files } = memory(() => OTHER)
    await store.put(brief('1'), G, OWNER)
    expect(files.size).toBe(0)
    expect(await store.get('1', 60_000, G, OWNER)).toBeNull()
  })

  it('a save for the owner in force is written', async () => {
    const { store } = memory(() => OWNER)
    await store.put(brief('1'), G, OWNER)
    expect((await store.get('1', 60_000, G, OWNER))?.meetingKey).toBe('1')
  })

  it('signed out reads and writes nothing', async () => {
    const { store, files } = memory(() => null)
    await store.put(brief('1'), G)
    expect(files.size).toBe(0)
    expect(await store.get('1', 60_000, G)).toBeNull()
  })
})

describe('production brief cache', () => {
  const dirs: string[] = []
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true })
  })

  it('keeps one sealed file per partition under live-coach-brief', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'synthetic-coach-brief-'))
    dirs.push(dir)
    const cache = createBriefCache(
      dir,
      { currentOwnerKey: () => OWNER.ownerKey, currentTenantKey: () => OWNER.tenantKey },
      { seal, open },
      () => PID
    )
    await cache.put(brief('1', Date.now()), G)
    expect(existsSync(join(dir, 'live-coach-brief'))).toBe(true)
    expect(readdirSync(join(dir, 'live-coach-brief'))).toEqual([`${PID}.bin`])
    expect((await cache.get('1', 60_000, G))?.meetingKey).toBe('1')
  })
})
