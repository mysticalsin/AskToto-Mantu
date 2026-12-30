import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import { BRAIN_STRUCTURE_IPC, type BrainStructureView } from '@shared/brain-structure'
import type { Settings } from '@shared/ipc'
import { registerBrainStructureIpc } from '../../ipc/brain-structure-ipc'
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
