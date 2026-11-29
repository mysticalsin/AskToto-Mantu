import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
