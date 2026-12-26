// An erasure stops when the owner who confirmed it is gone (2d6aa948a2).
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Settings, SaveMeeting } from '@shared/ipc'
import { DATA_STORES } from '@shared/data-store-inventory'
import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useStorageForTests } from '../../infra/storage/meetings-storage'
import { propagateMeetingMemoryDeletion } from '../../memory-server/delete-propagation'
import { deleteAllMeetings } from '../../recall'
import { saveMeeting } from '../../transcripts'
import { createProductionErasers, pathsOf, type ErasureHost } from './erasers'

vi.mock('electron')
let testSettings: Settings
vi.mock('../../store', () => ({ getSettings: () => testSettings }))
vi.mock('../../memory-server/delete-propagation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../memory-server/delete-propagation')>()),
  propagateMeetingMemoryDeletion: vi.fn(async () => undefined)
}))

const SEED = 20261129
const roots: string[] = []
afterEach(() => {
  while (roots.length) rmSync(roots.pop() as string, { recursive: true, force: true })
})

function dir(): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'synthetic-owner-')))
  roots.push(path)
  return path
}

const base = (startedAt: number): SaveMeeting => ({
  title: 'synthetic',
  mode: 'meeting',
  startedAt,
  lines: [],
  recap: 'synthetic'
})

describe('erasure does not continue into the next owner (2d6aa948a2)', () => {
  it('deleteAllMeetings leaves every file when the owner is already gone', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 4 }), async (n) => {
        useStorageForTests()
        const folder = dir()
        testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
        vi.mocked(propagateMeetingMemoryDeletion).mockClear()
        const files: string[] = []
        for (let i = 0; i < n; i++) files.push(await saveMeeting(testSettings, base(1_700_000_000_000 + i * 60_000)))
        const result = await deleteAllMeetings(() => false)
        expect(result.deleted).toBe(0)
        expect(result.failed).toHaveLength(n)
        expect(result.ok).toBe(false)
        expect(files.filter((file) => existsSync(file))).toHaveLength(n)
        expect(existsSync(join(folder, 'index.md'))).toBe(true)
        expect(propagateMeetingMemoryDeletion).not.toHaveBeenCalled()
      }),
      { seed: SEED, numRuns: 12 }
    )
  })

  it('withholds every tombstone when the owner is gone after the first read', async () => {
    useStorageForTests()
    const folder = dir()
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
    vi.mocked(propagateMeetingMemoryDeletion).mockClear()
    const files = [
      await saveMeeting(testSettings, base(1_700_000_000_000)),
      await saveMeeting(testSettings, base(1_700_000_060_000))
    ]
    let reads = 0
    const result = await deleteAllMeetings(() => {
      reads += 1
      return reads === 1
    })
    expect(result.deleted).toBe(0)
    expect(propagateMeetingMemoryDeletion).not.toHaveBeenCalled()
    expect(files.filter((file) => existsSync(file))).toHaveLength(1)
    expect(existsSync(join(folder, 'index.md'))).toBe(true)
    expect(reads).toBeGreaterThan(1)
    expect(result.failed).toHaveLength(2)
    expect(result.ok).toBe(false)
  })

  it('the brain eraser keeps the root it started on when the owner changes mid-erase', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.hexaString({ minLength: 24, maxLength: 24 }),
        fc.hexaString({ minLength: 24, maxLength: 24 }),
        async (a, b) => {
          fc.pre(a !== b)
          const meet = dir()
          const rootA = join(meet, `.brain-p-${a}`)
          const rootB = join(meet, `.brain-p-${b}`)
          mkdirSync(rootA)
          mkdirSync(rootB)
          writeFileSync(join(rootA, 'x'), 'synthetic')
          writeFileSync(join(rootB, 'x'), 'synthetic')
          let calls = 0
          const host = {
            brainRoot: () => (calls++ === 0 ? rootA : rootB),
            purgeBrain: () => ({ ok: true })
          } as ErasureHost
          const outcome = await createProductionErasers(host).brain!.erase()
          expect(outcome).toEqual({ outcome: 'erased', count: expect.any(Number) })
          expect(existsSync(join(rootB, 'x'))).toBe(true)
          expect(existsSync(rootA)).toBe(false)
        }
      ),
      { seed: SEED, numRuns: 20 }
    )
  })

  it('a partition id that is not this owner does not build a store path', () => {
    const entry = DATA_STORES.find((row) => row.id === 'dictation-memory')
    if (!entry) throw new Error('dictation-memory missing')
    const userData = () => '/synthetic-userdata'
    fc.assert(
      fc.property(fc.string({ maxLength: 40 }), (pid) => {
        const paths = pathsOf(entry, { userData, partitionId: () => pid })
        const own = pid === 'legacy' || /^[0-9a-f]{24}$/.test(pid)
        if (!own) {
          expect(paths).toBeNull()
          return
        }
        expect(paths?.every((path) => path.startsWith('/synthetic-userdata'))).toBe(true)
        expect(paths?.some((path) => path.includes(pid))).toBe(true)
        expect(paths?.every((path) => !path.includes('..'))).toBe(true)
      }),
      { seed: SEED, numRuns: 200 }
    )
  })
})
