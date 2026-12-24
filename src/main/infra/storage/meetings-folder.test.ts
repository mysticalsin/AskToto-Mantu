import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron')
// The real writeFile opens the file first and writes after that. Here something else always comes in between.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    writeFile: async (file: string, text: string, options: { encoding: BufferEncoding; flag: string }) => {
      const handle = await actual.open(file, options.flag)
      try {
        await new Promise((resolve) => setTimeout(resolve, 20))
        await handle.writeFile(text, options.encoding)
      } finally {
        await handle.close()
      }
    }
  }
})

import type { Settings } from '@shared/ipc'
import { INDEX_HEADER, README } from '../../transcript-markdown-documents'
import { appendIndexRow, ensureMeetingsFolder, freeFile } from './meetings-folder'

describe('the meetings folder', () => {
  let base: string
  let folder: string
  const settings = (meetingsFolder: string): Settings => ({ meetingsFolder }) as Settings
  const text = (name: string): string => readFileSync(join(folder, name), 'utf8')
  const row = (title: string): Promise<void> =>
    appendIndexRow(folder, '2026-01-02 10:00', title, 'meeting', 1, `${title}.md`)

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'metis-folder-'))
    folder = join(base, 'meetings')
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  it('is made with its README and index, and never writes over what the person has there', async () => {
    await expect(ensureMeetingsFolder(settings(folder))).resolves.toBe(folder)
    expect(text('README.md')).toBe(README)
    expect(text('index.md')).toBe(INDEX_HEADER)
    writeFileSync(join(folder, 'README.md'), 'my own read me')
    writeFileSync(join(folder, 'index.md'), 'my own index')
    await ensureMeetingsFolder(settings(folder))
    expect(text('README.md')).toBe('my own read me')
    expect(text('index.md')).toBe('my own index')
  })

  it('does not throw for a drive that is missing or cannot be written', async () => {
    // Nothing can be made under a plain file, on any system.
    writeFileSync(join(base, 'file'), '')
    const gone = join(base, 'file', 'meetings')
    await expect(ensureMeetingsFolder(settings(gone))).resolves.toBe(gone)
    await expect(appendIndexRow(gone, '2026-01-02 10:00', 'a', 'meeting', 1, 'a.md')).resolves.toBeUndefined()
  })

  it('makes a lost index again, with one header, for rows written at once', async () => {
    await ensureMeetingsFolder(settings(folder))
    rmSync(join(folder, 'index.md'))
    await Promise.all([ensureMeetingsFolder(settings(folder)), row('first'), row('second')])
    const index = text('index.md')
    expect(index.startsWith(INDEX_HEADER)).toBe(true)
    expect(index.split(INDEX_HEADER)).toHaveLength(2)
    expect(index).toContain('[open](first.md)')
    expect(index).toContain('[open](second.md)')
  })

  it('gives the next free name', async () => {
    await ensureMeetingsFolder(settings(folder))
    for (const name of ['name.md', 'name-2.md', 'name-3.md']) {
      const file = await freeFile(folder, 'name')
      expect(file).toBe(join(folder, name))
      writeFileSync(file, '')
    }
  })
})
