/** SEC M4: the stores "Delete all my data" used to leave behind, erased by their inventory rows and by the one-button flow. */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DATA_STORES, dataStoresFor } from '@shared/data-store-inventory'
import { createProductionErasers, eraseDeleteAllResidue, type ErasureHost } from './erasers'

const roots: string[] = []
afterEach(() => {
  while (roots.length) rmSync(roots.pop() as string, { recursive: true, force: true })
})

function layout(): { user: string; meetings: string; brain: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'synthetic-residue-')))
  roots.push(root)
  const user = join(root, 'userData')
  const meetings = join(root, 'meetings')
  mkdirSync(user, { recursive: true })
  mkdirSync(meetings, { recursive: true })
  return { user, meetings, brain: join(meetings, '.brain') }
}

const put = (path: string): void => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, 'synthetic')
}

const hostFor = (l: { user: string; brain: string }): ErasureHost =>
  ({ userData: () => l.user, partitionId: () => 'legacy', brainRoot: () => l.brain }) as unknown as ErasureHost

const STORE_FILES: Record<string, string[]> = {
  voiceprints: ['voiceprints.json', 'voiceprints.bin', 'voiceprints.bin.tmp'],
  'voiceprint-meetings': ['voiceprint-meetings.bin', 'voiceprint-meetings.bin.tmp'],
  'import-jobs': ['import-jobs/a.json'],
  'time-saved-log': ['time-saved.jsonl'],
  'meeting-journal': ['meeting-journal/j.bin']
}

describe('inventory rows for the leftover stores', () => {
  it.each(Object.keys(STORE_FILES))('%s is a delete row and its paths cover every file the store writes', (id) => {
    const entry = DATA_STORES.find((e) => e.id === id)
    expect(entry?.erase).toBe('delete')
    for (const file of STORE_FILES[id]) {
      const top = file.split('/')[0]
      expect(entry?.paths).toContain(top === file ? file : top)
    }
  })

  it('voiceprints are listed as sealed at rest', () => {
    expect(DATA_STORES.find((e) => e.id === 'voiceprints')?.encryptedAtRest).toBe('always')
    expect(dataStoresFor('delete').map((e) => e.id)).toEqual(expect.arrayContaining(['voiceprints', 'brain-backup']))
  })
})

describe.each(Object.keys(STORE_FILES))('production eraser: %s', (id) => {
  it('removes the store and reports it gone', async () => {
    const l = layout()
    for (const f of STORE_FILES[id]) put(join(l.user, f))
    const eraser = createProductionErasers(hostFor(l))[id as 'voiceprints']
    expect(await eraser?.present?.()).toBe(true)
    expect((await eraser?.erase())?.outcome).toBe('erased')
    for (const f of STORE_FILES[id]) expect(existsSync(join(l.user, f))).toBe(false)
    expect(await eraser?.present?.()).toBe(false)
  })
})

describe('brain backup erasure in the meetings folder', () => {
  it('removes the .backup-v1 copy and its temp, and nothing of the user', async () => {
    const l = layout()
    put(join(`${l.brain}.backup-v1`, 'entities', 'person', 'a.json'))
    put(join(`${l.brain}.backup-v1.tmp-abc123`, 'index.json'))
    put(join(l.brain, 'index.json'))
    put(join(l.meetings, 'notes.md'))
    put(join(l.meetings, '.brain-p-' + 'b'.repeat(24), 'index.json')) // another owner's store
    const result = await eraseDeleteAllResidue(hostFor(l))
    expect(result).toEqual({ ok: true, failed: [] })
    expect(existsSync(`${l.brain}.backup-v1`)).toBe(false)
    expect(existsSync(`${l.brain}.backup-v1.tmp-abc123`)).toBe(false)
    expect(existsSync(join(l.meetings, 'notes.md'))).toBe(true)
    expect(existsSync(join(l.meetings, '.brain-p-' + 'b'.repeat(24)))).toBe(true)
  })
})

describe('eraseDeleteAllResidue reports honestly', () => {
  it('is ok with nothing to remove', async () => {
    expect(await eraseDeleteAllResidue(hostFor(layout()))).toEqual({ ok: true, failed: [] })
  })

  it('erases the voice prints kept from recent meetings together with the rest', async () => {
    const l = layout()
    put(join(l.user, 'voiceprint-meetings.bin'))
    put(join(l.user, 'voiceprint-meetings.bin.tmp'))
    expect(await eraseDeleteAllResidue(hostFor(l))).toEqual({ ok: true, failed: [] })
    expect(existsSync(join(l.user, 'voiceprint-meetings.bin'))).toBe(false)
    expect(existsSync(join(l.user, 'voiceprint-meetings.bin.tmp'))).toBe(false)
  })

  it('erases device-wide stores even when no partition is verified (none of them is partition-bound)', async () => {
    const l = layout()
    put(join(l.user, 'voiceprints.bin'))
    expect((await eraseDeleteAllResidue({ ...hostFor(l), partitionId: () => null })).ok).toBe(true)
    expect(existsSync(join(l.user, 'voiceprints.bin'))).toBe(false)
  })
})
