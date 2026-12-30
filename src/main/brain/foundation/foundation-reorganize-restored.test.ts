import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import { BRAIN_STRUCTURE_IPC, type BrainStructureView } from '@shared/brain-structure'
import type { Settings } from '@shared/ipc'
import { registerBrainStructureIpc } from '../../ipc/brain-structure-ipc'
import { followOnce, followRecords } from './follow'
import { checkBrainHealth } from './health'
import { startReorganize } from './maintain'

vi.mock('electron')

const roots: string[] = []

afterEach(async () => {
  while (roots.length) {
    const path = roots.pop()
    if (path) await rm(path, { recursive: true, force: true })
  }
})

describe('reorganize after an incomplete restore', () => {
  it('clears restored once the interrupted map is finished', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'brain-restored-'))
    roots.push(folder)
    const root = join(folder, '.brain')
    await mkdir(join(root, 'notes'), { recursive: true })
    await mkdir(join(root, '.metis'), { recursive: true })
    const original = '# Note\n\nA topic.\n'
    await writeFile(join(root, 'notes/see.md'), original)
    const map = {
      completed: false,
      restored: true,
      backup: '',
      backupFiles: 0,
      backupBytes: 0,
      moves: [{ from: 'notes/see.md', to: 'topics/see.md', convert: false, done: false }],
      projections: []
    }
    await writeFile(join(root, '.metis/migration-map.json'), `${JSON.stringify(map)}\n`)
    await startReorganize({ meetingsFolder: folder })
    const saved = JSON.parse(await readFile(join(root, '.metis/migration-map.json'), 'utf8')) as {
      completed?: boolean
      restored?: boolean
    }
    expect(saved.completed).toBe(true)
    expect(saved.restored).toBe(false)
    expect(await readFile(join(root, 'topics/see.md'), 'utf8')).toContain('A topic.')
    expect(await readFile(join(root, 'notes/see.md'), 'utf8').catch(() => '')).toBe('')
  })

  it('guard: a reorganize that stops on a missing source keeps restored', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'brain-restored-'))
    roots.push(folder)
    const root = join(folder, '.brain')
    await mkdir(join(root, '.metis'), { recursive: true })
    const map = {
      completed: false,
      restored: true,
      backup: '',
      backupFiles: 0,
      backupBytes: 0,
      moves: [{ from: 'notes/missing.md', to: 'topics/missing.md', convert: false, done: false }],
      projections: []
    }
    await writeFile(join(root, '.metis/migration-map.json'), `${JSON.stringify(map)}\n`)
    await startReorganize({ meetingsFolder: folder })
    const saved = JSON.parse(await readFile(join(root, '.metis/migration-map.json'), 'utf8')) as {
      completed?: boolean
      restored?: boolean
    }
    expect(saved.completed).toBe(false)
    expect(saved.restored).toBe(true)
  })
})

describe('the Settings brain actions with the default meetings folder', () => {
  it('reorganize and restore work in the folder in force', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'brain-default-'))
    roots.push(userData)
    const before = process.env.ASKTOTO_USERDATA
    process.env.ASKTOTO_USERDATA = userData
    try {
      const root = join(userData, 'Métis Meetings', '.brain')
      await mkdir(join(root, 'notes'), { recursive: true })
      await writeFile(join(root, 'notes/see.md'), '# Note\n\nA topic.\n')
      let run: (event: IpcMainInvokeEvent, raw: unknown) => Promise<BrainStructureView> = async () => {
        throw new Error('not registered')
      }
      registerBrainStructureIpc({
        ipcMain: {
          handle: (channel, handler) => {
            if (channel === BRAIN_STRUCTURE_IPC) run = handler as typeof run
          }
        },
        assertMainWindow: () => undefined,
        assertBrainReader: () => undefined,
        requireAuth: () => true,
        settings: () => ({ meetingsFolder: '' }) as Settings
      })
      const send = (op: string): Promise<BrainStructureView> => run({} as IpcMainInvokeEvent, { op })
      // Nothing was reorganized yet, so there is nothing to restore and nothing failed.
      expect((await send('restore')).ok).toBe(true)
      expect((await send('reorganize')).ok).toBe(true)
      expect(await readFile(join(root, 'topics/see.md'), 'utf8')).toContain('A topic.')
    } finally {
      if (before === undefined) delete process.env.ASKTOTO_USERDATA
      else process.env.ASKTOTO_USERDATA = before
    }
  })
})

describe('two records of one name', () => {
  const ids = ['zed-qq', 'zed-qq-2']

  async function reorganized(): Promise<{ folder: string; root: string }> {
    const folder = await mkdtemp(join(tmpdir(), 'brain-namesakes-'))
    roots.push(folder)
    const root = join(folder, '.brain')
    await mkdir(join(root, 'entities/person'), { recursive: true })
    for (const [n, id] of ids.entries()) {
      const commitments = [{ text: `send plan ${n}`, date: `2026-06-0${n + 1}`, by: 'Zed Qq' }]
      await writeFile(join(root, `entities/person/${id}.json`), JSON.stringify({ id, name: 'Zed Qq', commitments }))
    }
    expect((await startReorganize({ meetingsFolder: folder })).ok).toBe(true)
    return { folder, root }
  }

  async function naming(dir: string): Promise<string[]> {
    const out: string[] = []
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) out.push(...(await naming(path)))
      else if (/zed.qq/i.test(await readFile(path, 'utf8'))) out.push(path)
    }
    return out
  }

  async function forgetBoth(root: string): Promise<void> {
    for (const id of ids) await rm(join(root, `entities/person/${id}.json`))
    expect(await followRecords(root, { write: true, gone: ids.map((id) => `person:${id}`) })).toBe(0)
    expect(await naming(root)).toEqual([])
  }

  it('keep a page each, and both go when both are forgotten', async () => {
    const { root } = await reorganized()
    for (const id of ids) expect(await readFile(join(root, `people/${id}.md`), 'utf8')).not.toContain('Joined')
    await forgetBoth(root)
  })

  it('get a page each again where an earlier version joined them', async () => {
    const { root } = await reorganized()
    const mapAt = join(root, '.metis/migration-map.json')
    const map = await readFile(mapAt, 'utf8')
    // The earlier version did not know these pages as record pages and joined them.
    await writeFile(mapAt, JSON.stringify({ ...JSON.parse(map), projections: [] }))
    await checkBrainHealth(root, { fix: true })
    await writeFile(mapAt, map)
    expect(await readFile(join(root, 'people/zed-qq.md'), 'utf8')).toContain('Joined with another page')
    await followOnce(root, { write: true, again: false })
    expect(await readFile(join(root, 'people/zed-qq.md'), 'utf8')).not.toContain('send plan 1')
    expect(await readFile(join(root, 'people/zed-qq-2.md'), 'utf8')).toContain('send plan 1')
    await forgetBoth(root)
  })
})

describe('a page that was taken for a moment comes back', () => {
  const ada = { id: 'ada', name: 'Ada Vale', commitments: [{ text: 'send the plan', date: '2026-06-01' }] }

  async function reorganized(): Promise<{ folder: string; root: string; record: string }> {
    const folder = await mkdtemp(join(tmpdir(), 'brain-owed-'))
    roots.push(folder)
    const root = join(folder, '.brain')
    const record = join(root, 'entities/person/ada.json')
    await mkdir(join(root, 'entities/person'), { recursive: true })
    await writeFile(record, JSON.stringify(ada))
    expect((await startReorganize({ meetingsFolder: folder })).ok).toBe(true)
    return { folder, root, record }
  }

  const change = (root: string): Promise<number> => followRecords(root, { write: true, changed: ['person:ada'] })

  it('after a merge is undone', async () => {
    const { folder, root, record } = await reorganized()
    await writeFile(record, JSON.stringify({ id: 'ada', merged_into: 'bob' }))
    expect(await change(root)).toBe(0)
    // Reorganize writes no page for the small file a merge leaves.
    await startReorganize({ meetingsFolder: folder })
    await expect(readFile(join(root, 'people/ada.md'), 'utf8')).rejects.toThrow()
    await writeFile(record, JSON.stringify(ada))
    expect(await change(root)).toBe(0)
    expect(await readFile(join(root, 'people/ada.md'), 'utf8')).toContain('send the plan')
  })

  it('drops the path of a merged record once that record is gone', async () => {
    const { root, record } = await reorganized()
    await writeFile(record, JSON.stringify({ id: 'ada', merged_into: 'bob' }))
    await change(root)
    await rm(record)
    await followRecords(root, { write: true, changed: [] })
    expect(await readFile(join(root, '.metis/migration-map.json'), 'utf8')).not.toContain('people/ada.md')
  })

  it('at the next start when writing it failed', async () => {
    const { root } = await reorganized()
    await followOnce(root, { write: true, again: false })
    // A file where the decisions folder belongs: the page can be removed, not written again.
    await rm(join(root, 'decisions'), { recursive: true })
    await writeFile(join(root, 'decisions'), '')
    expect(await change(root)).toBeGreaterThan(0)
    await rm(join(root, 'decisions'))
    await followOnce(root, { write: true, again: false })
    expect(await readFile(join(root, 'people/ada.md'), 'utf8')).toContain('send the plan')
  })
})
