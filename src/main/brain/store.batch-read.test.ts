import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'

vi.mock('electron')

import type { StorageFs } from '../infra/storage/gateway'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { brainDir, loadJsonBatch } from './store'

function countingFs() {
  const counts = { lstat: 0, stat: 0, realpath: 0, readFile: 0 }
  const readPaths: string[] = []
  const fs: StorageFs = {
    readdir: (p) => readdir(p),
    lstat: async (p) => {
      counts.lstat += 1
      const stats = await lstat(p)
      return { isSymbolicLink: stats.isSymbolicLink(), stats }
    },
    stat: async (p) => {
      counts.stat += 1
      return stat(p)
    },
    realpath: async (p) => {
      counts.realpath += 1
      return realpath(p)
    },
    readFile: async (p) => {
      counts.readFile += 1
      readPaths.push(p)
      return readFile(p)
    }
  }
  return { fs, counts, readPaths }
}

describe('loadJsonBatch batched gateway read', () => {
  let root: string
  let outside: string
  let settings: Settings

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'metis-batch-read-'))
    outside = mkdtempSync(join(tmpdir(), 'metis-batch-outside-'))
    settings = { meetingsFolder: root, encryptTranscripts: false } as Settings
    mkdirSync(join(brainDir(settings), 'meetings'), { recursive: true })
    mkdirSync(join(brainDir(settings), 'entities', 'deal'), { recursive: true })
    useStorageForTests()
  })

  afterEach(() => {
    useStorageForTests()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    rmSync(outside, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('reads classified regular files once per file without per-file stat or per-file realpath', async () => {
    const rels: string[] = []
    for (let i = 0; i < 20; i++) {
      const rel = join('meetings', `m-${i}.json`)
      writeFileSync(join(brainDir(settings), rel), JSON.stringify({ n: i }))
      rels.push(rel)
    }
    for (let i = 0; i < 5; i++) {
      const rel = join('entities', 'deal', `d-${i}.json`)
      writeFileSync(join(brainDir(settings), rel), JSON.stringify({ n: 100 + i }))
      rels.push(rel)
    }

    const { fs, counts } = countingFs()
    useStorageForTests({ fs })

    const loaded = await loadJsonBatch(settings, rels, (v) => (v as { n: number }).n)

    expect(loaded).toEqual([
      ...Array.from({ length: 20 }, (_, i) => i),
      ...Array.from({ length: 5 }, (_, i) => 100 + i)
    ])
    expect(counts.readFile).toBe(25)
    expect(counts.stat).toBe(0)
    // Only the root plus the two unique parent directories (.brain/meetings and .brain/entities/deal).
    expect(counts.realpath).toBeLessThanOrEqual(4)
  })

  it('refuses a parent-directory link and a leaf symlink pointing outside the meetings root', async () => {
    writeFileSync(join(outside, 'secret.json'), JSON.stringify({ secret: true }))
    symlinkSync(outside, join(brainDir(settings), 'escaped-dir'), 'junction')
    let leafCreated = false
    try {
      symlinkSync(join(outside, 'secret.json'), join(brainDir(settings), 'meetings', 'leaf-escape.json'))
      leafCreated = true
    } catch {
      // Unprivileged Windows runners may disallow file symlinks; directory junction still runs on all OSes.
    }
    writeFileSync(join(brainDir(settings), 'meetings', 'safe.json'), JSON.stringify({ ok: true }))

    const { fs, readPaths } = countingFs()
    useStorageForTests({ fs })

    const rels = [
      join('escaped-dir', 'secret.json'),
      join('meetings', 'safe.json'),
      ...(leafCreated ? [join('meetings', 'leaf-escape.json')] : [])
    ]
    const loaded = await loadJsonBatch(settings, rels, (v) => v as Record<string, boolean>)

    expect(loaded[0]).toBeNull()
    expect(loaded[1]).toEqual({ ok: true })
    if (leafCreated) expect(loaded[2]).toBeNull()
    expect(readPaths.some((p) => p.includes('secret.json'))).toBe(false)
  })

  it('never reads a file classified dataless', async () => {
    writeFileSync(join(brainDir(settings), 'meetings', 'cloud.json'), JSON.stringify({ ok: true }))
    writeFileSync(join(brainDir(settings), 'meetings', 'local.json'), JSON.stringify({ ok: true }))

    const { fs, readPaths } = countingFs()
    useStorageForTests({
      fs,
      detector: {
        classify: async (files) =>
          new Map(files.map((f) => [f.path, f.path.includes('cloud.json') ? 'dataless' : 'local']))
      }
    })

    const loaded = await loadJsonBatch(
      settings,
      [join('meetings', 'cloud.json'), join('meetings', 'local.json')],
      (v) => v as Record<string, boolean>
    )

    expect(loaded).toEqual([null, { ok: true }])
    expect(readPaths.some((p) => p.includes('cloud.json'))).toBe(false)
  })
})
