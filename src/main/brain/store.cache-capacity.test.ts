import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { brainDir, loadJsonBatch } from './store'

vi.mock('electron')

describe('brain jsonCache capacity for 2,000+ meeting libraries', () => {
  let folder: string
  let s: Settings

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'metis-brain-cache-cap-'))
    s = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    useStorageForTests()
    rmSync(folder, { recursive: true, force: true })
  })

  it('keeps 2,150 small brain JSON files hot in cache without LRU thrashing', async () => {
    const dir = join(brainDir(s), 'meetings')
    mkdirSync(dir, { recursive: true })
    const rels: string[] = []
    for (let i = 0; i < 2150; i++) {
      const rel = join('meetings', `m-${i}.json`)
      rels.push(rel)
      writeFileSync(join(brainDir(s), rel), `{"n":${i}}`)
    }

    const first = await loadJsonBatch(s, rels, (v) => v as { n: number })
    expect(first).toHaveLength(2150)

    let diskReads = 0
    const read = async (path: string): Promise<Buffer> => {
      diskReads += 1
      return readFile(path)
    }
    useStorageForTests({
      fs: {
        readdir: (path) => readdir(path),
        readFile: read,
        readFileBounded: read,
        realpath: (path) => realpath(path),
        stat: (path) => stat(path),
        lstat: async (path) => {
          const stats = await lstat(path)
          return { isSymbolicLink: stats.isSymbolicLink(), stats }
        }
      }
    })

    const second = await loadJsonBatch(s, rels, (v) => v as { n: number })
    expect(second).toHaveLength(2150)
    expect(diskReads).toBe(0)
  })
})
