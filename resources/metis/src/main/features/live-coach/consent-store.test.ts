import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SealedScope } from '../../infra/storage/sealed-scoped-store'
import { createCoachConsent, createCoachConsentStore } from './consent-store'

const PID = 'a1'.repeat(12)
const OWNER: SealedScope = { partitionId: PID, ownerKey: 'a'.repeat(64), tenantKey: 'b'.repeat(64) }
const OTHER: SealedScope = { ...OWNER, ownerKey: 'c'.repeat(64) }
const seal = (plain: string): Buffer => Buffer.from(plain, 'utf8')
const open = (sealed: Buffer): string => sealed.toString('utf8')

const T0 = 1_700_000_000_000
const DAY = 24 * 60 * 60 * 1000

function memory(scope: () => SealedScope | null) {
  const clock = { now: T0 }
  const files = new Map<string, Buffer>()
  const store = createCoachConsentStore({
    io: {
      read: async (pid) => files.get(pid) ?? null,
      write: async (pid, data) => void files.set(pid, data)
    },
    seal,
    open,
    scope,
    now: () => clock.now
  })
  return { store, files, clock }
}

describe('coach consent store', () => {
  it('answers unset when nothing is recorded', async () => {
    const { store } = memory(() => OWNER)
    await expect(store.get('1700000000000')).resolves.toBe('unset')
  })

  it('keeps accepted and refused per meeting', async () => {
    const { store } = memory(() => OWNER)
    await expect(store.set('1', 'accepted')).resolves.toBe(true)
    await expect(store.set('2', 'refused')).resolves.toBe(true)
    await expect(store.get('1')).resolves.toBe('accepted')
    await expect(store.get('2')).resolves.toBe('refused')
    await expect(store.get('3')).resolves.toBe('unset')
  })

  it('a later answer for the same meeting replaces the earlier one', async () => {
    const { store } = memory(() => OWNER)
    await store.set('1', 'refused')
    await store.set('1', 'accepted')
    await expect(store.get('1')).resolves.toBe('accepted')
  })

  it('another owner never reads this owner decision and cannot overwrite the file', async () => {
    let scope: SealedScope | null = OWNER
    const { store, files } = memory(() => scope)
    await store.set('1', 'accepted')
    const before = files.get(PID)
    scope = OTHER
    await expect(store.get('1')).resolves.toBe('unset')
    await expect(store.set('1', 'refused')).resolves.toBe(false)
    expect(files.get(PID)).toBe(before)
  })

  it('with nobody signed in it answers unset and writes nothing', async () => {
    const { store, files } = memory(() => null)
    await expect(store.get('1')).resolves.toBe('unset')
    await expect(store.set('1', 'accepted')).resolves.toBe(false)
    expect(files.size).toBe(0)
  })

  it('a file that cannot be opened counts as unset, never as yes', async () => {
    const { store, files } = memory(() => OWNER)
    await store.set('1', 'accepted')
    files.set(PID, Buffer.from('not json'))
    await expect(store.get('1')).resolves.toBe('unset')
  })

  it('does not honour a decision given before the moment asked about, and keeps one given at it', async () => {
    const { store, clock } = memory(() => OWNER)
    await store.set('1', 'accepted')
    clock.now = T0 + 1000
    await expect(store.get('1', T0)).resolves.toBe('accepted')
    await expect(store.get('1', T0 + 1)).resolves.toBe('unset')
    await expect(store.get('1')).resolves.toBe('accepted')
  })

  it('drops a decision older than 30 days when the store is read, and the file no longer holds it', async () => {
    const { store, files, clock } = memory(() => OWNER)
    await store.set('1', 'accepted')
    clock.now = T0 + 20 * DAY
    await store.set('2', 'refused')
    clock.now = T0 + 30 * DAY
    await expect(store.get('1')).resolves.toBe('accepted')
    clock.now = T0 + 30 * DAY + 1
    await expect(store.get('1')).resolves.toBe('unset')
    await expect(store.get('2')).resolves.toBe('refused')
    const stored = files.get(PID)?.toString('utf8') ?? ''
    expect(stored).not.toContain('"meetingKey":"1"')
    expect(stored).toContain('"meetingKey":"2"')
  })

  it('writing also drops decisions older than 30 days', async () => {
    const { store, files, clock } = memory(() => OWNER)
    await store.set('1', 'accepted')
    clock.now = T0 + 31 * DAY
    await store.set('2', 'accepted')
    expect(files.get(PID)?.toString('utf8')).not.toContain('"meetingKey":"1"')
  })

  it('keeps only the newest records', async () => {
    const { store } = memory(() => OWNER)
    for (let n = 1; n <= 505; n++) await store.set(String(n), 'accepted')
    await expect(store.get('1')).resolves.toBe('unset')
    await expect(store.get('505')).resolves.toBe('accepted')
  })
})

describe('production consent store', () => {
  const dirs: string[] = []
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true })
  })

  it('writes one sealed file per partition under the live-coach folder', async () => {
    const root = mkdtempSync(join(tmpdir(), 'synthetic-coach-consent-'))
    dirs.push(root)
    const consent = createCoachConsent(
      root,
      { currentOwnerKey: () => OWNER.ownerKey, currentTenantKey: () => OWNER.tenantKey },
      { seal, open },
      () => PID
    )
    await consent.set('1', 'accepted')
    expect(readdirSync(join(root, 'live-coach'))).toEqual([`${PID}.bin`])
    await expect(consent.get('1')).resolves.toBe('accepted')
  })
})
