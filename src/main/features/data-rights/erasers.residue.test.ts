/** SEC M4: the stores "Delete all my data" used to leave behind, erased by their inventory rows and by the one-button flow. */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { DATA_STORES, dataStoresFor } from '@shared/data-store-inventory'
import {
  DELETE_ALL_ERASED_STORE_IDS,
  createProductionErasers,
  eraseDeleteAllResidue,
  type ErasureHost
} from './erasers'
import { readModuleSource } from '../../../test-helpers/module-source'

const here = dirname(fileURLToPath(import.meta.url))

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

describe('SEC-212 NEW-7: delete-all also erases conversations, memory, participant notes and crash dumps', () => {
  const NOTE = `participant-notes-${'a'.repeat(32)}.md`
  const seed = (l: { user: string; meetings: string }): string[] => {
    const files = [
      join(l.user, 'conversations', 'legacy.bin'),
      join(l.user, 'conversations', 'legacy', 'thread.bin'),
      join(l.user, 'conversation-workspace', 'legacy.bin'),
      join(l.user, 'user-memory', 'legacy.um1'),
      join(l.user, 'dictation-memory', 'journal', 'j.bin'),
      join(l.user, 'suggestions', 'legacy.bin'),
      join(l.user, 'routines', 'legacy.bin'),
      join(l.user, 'assistants', 'legacy.bin'),
      join(l.user, 'onboarding', 'legacy.bin'),
      join(l.user, 'context-snapshots', 's.bin'),
      join(l.user, 'crash-1.log'),
      join(l.user, 'Crashpad', 'completed', 'dump.dmp'),
      join(l.meetings, 'Inbox', NOTE),
      join(l.meetings, '.autosave-draft-x.md')
    ]
    for (const f of files) put(f)
    return files
  }
  const full = (l: { user: string; meetings: string; brain: string }): ErasureHost =>
    ({ ...hostFor(l), meetingsFolder: () => l.meetings }) as unknown as ErasureHost

  it('removes every one of them and leaves the user own files and other owners', async () => {
    const l = layout()
    const files = seed(l)
    put(join(l.meetings, 'Inbox', 'my-own-note.md'))
    put(join(l.user, 'conversations', 'b'.repeat(24) + '.bin')) // another owner's partition file
    const result = await eraseDeleteAllResidue(full(l))
    expect(result).toEqual({ ok: true, failed: [] })
    for (const f of files) expect(existsSync(f), f).toBe(false)
    expect(existsSync(join(l.meetings, 'Inbox', 'my-own-note.md'))).toBe(true)
    expect(existsSync(join(l.user, 'conversations', 'b'.repeat(24) + '.bin'))).toBe(true)
  })
})

describe('eraseDeleteAllResidue reports honestly', () => {
  it('is ok with nothing to remove', async () => {
    expect(await eraseDeleteAllResidue(hostFor(layout()))).toEqual({ ok: true, failed: [] })
  })

  it('N4: with no verified partition, device-wide stores are erased and partition-bound stores are reported failed, never silently skipped', async () => {
    const l = layout()
    put(join(l.user, 'voiceprints.bin'))
    put(join(l.user, 'conversations', `${'c'.repeat(24)}.bin`))
    const bound = DELETE_ALL_ERASED_STORE_IDS.filter(
      (id) => DATA_STORES.find((e) => e.id === id)?.partitionPaths?.length
    )
    expect(bound.length).toBeGreaterThan(0)
    const result = await eraseDeleteAllResidue({ ...hostFor(l), partitionId: () => null })
    expect(result.ok).toBe(false)
    expect([...result.failed].sort()).toEqual([...bound].sort())
    expect(existsSync(join(l.user, 'voiceprints.bin'))).toBe(false)
    // Nothing is guessed: with no partition the bound files are left alone rather than swept blindly.
    expect(existsSync(join(l.user, 'conversations', `${'c'.repeat(24)}.bin`))).toBe(true)
  })

  it('N4: delete-all resolves the partition asynchronously, not from the synchronous memoryAccess()', () => {
    const { text } = readModuleSource(here, '../../ipc/recall-ipc')
    expect(text.includes('await resolveMemoryAccess()')).toBe(true)
    expect(/(^|[^A-Za-z])memoryAccess\(\)/.test(text)).toBe(false)
  })
})
