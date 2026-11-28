import { chmod, lstat, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { vaultHasLink } from './contain'
import { checkBrainHealth } from './health'
import { cloudSyncActive } from './io'
import { appendLog, rebuildIndexes } from './indexes'
import { migrateBrain, planMigration, restoreBrain } from './migrate'
import { foundationAskLines, queryBrain } from './reader'
import { writePerson } from './writer'

vi.mock('electron')

const roots: string[] = []

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}

async function removeTree(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true }).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err
  })
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => removeTree(dir)))
})

async function linkDir(target: string, path: string): Promise<void> {
  if (process.platform === 'win32') await symlink(target, path, 'junction')
  else await symlink(target, path)
}

describe('vault links stay outside reads and index writes', () => {
  it('does not read an outside page through a topics directory link', async () => {
    const root = await tempDir('brain-vault-')
    const outside = await tempDir('brain-outside-')
    const page = '# OUTSIDE\n'
    await writeFile(join(outside, 'page.md'), page)
    await linkDir(outside, join(root, 'topics'))
    expect(await queryBrain(root, 'OUTSIDE')).toEqual([])
    expect(await foundationAskLines(root, 'note OUTSIDE')).toEqual([])
    expect(await readFile(join(outside, 'page.md'), 'utf8')).toBe(page)
  })

  it('does not copy a hand index onto an outside page through a metis link', async () => {
    const root = await tempDir('brain-vault-')
    const outside = await tempDir('brain-outside-')
    await mkdir(join(root, 'people'), { recursive: true })
    await mkdir(join(outside, 'index-backup/people'), { recursive: true })
    await writeFile(join(root, 'people/index.md'), '# Hand index\n')
    await writeFile(join(root, 'people/ada.md'), '# Ada Quarry\n')
    const sentinel = join(outside, 'index-backup/people/index.md')
    await writeFile(sentinel, 'OUTSIDE')
    await linkDir(outside, join(root, '.metis'))
    await checkBrainHealth(root, { fix: true }).catch(() => undefined)
    expect(await readFile(sentinel, 'utf8')).toBe('OUTSIDE')
    await expect(lstat(join(outside, 'index-backup/people/index-2.md'))).rejects.toThrow()
    expect((await lstat(join(root, '.metis'))).isSymbolicLink()).toBe(true)
  })

  it('does not create an outside index backup through a metis link', async () => {
    const root = await tempDir('brain-vault-')
    const outside = await tempDir('brain-outside-')
    await mkdir(join(root, 'people'), { recursive: true })
    await writeFile(join(root, 'people/index.md'), '# Hand index\n')
    await writeFile(join(outside, 'keep.md'), 'OUTSIDE')
    await linkDir(outside, join(root, '.metis'))
    await rebuildIndexes(root).catch(() => undefined)
    expect(await readFile(join(outside, 'keep.md'), 'utf8')).toBe('OUTSIDE')
    await expect(lstat(join(outside, 'index-backup'))).rejects.toThrow()
    expect((await lstat(join(root, '.metis'))).isSymbolicLink()).toBe(true)
  })

  it('does not append a log line through a file link', async () => {
    const root = await tempDir('brain-vault-')
    const outside = await tempDir('brain-outside-')
    const page = join(outside, 'log.md')
    await writeFile(page, 'OUTSIDE')
    if (process.platform === 'win32') await symlink(page, join(root, 'log.md'), 'file')
    else await symlink(page, join(root, 'log.md'))
    await appendLog(root, '2026-04-02 migrate 1 project 0').catch(() => undefined)
    expect(await readFile(page, 'utf8')).toBe('OUTSIDE')
    await writePerson(root, { name: 'Ada Quarry', now: '2026-04-02T15:00:00.000Z' }).catch(() => undefined)
    expect(await readFile(page, 'utf8')).toBe('OUTSIDE')
  })

  it('does not move a note when a directory cannot be listed', async () => {
    if (process.platform === 'win32') return
    const root = await tempDir('brain-vault-')
    const outside = await tempDir('brain-outside-')
    await mkdir(join(root, 'notes'), { recursive: true })
    await mkdir(join(root, 'hidden'), { recursive: true })
    const note = '# Note\n\nA topic.\n'
    await writeFile(join(root, 'notes/see.md'), note)
    await writeFile(join(outside, 'note.md'), 'OUTSIDE')
    await linkDir(outside, join(root, 'hidden/linkdir'))
    await chmod(join(root, 'hidden'), 0)
    try {
      const result = await migrateBrain(root, { now: () => new Date('2026-04-02T15:04:05.000Z') })
      expect(result).toMatchObject({ ok: false, error: 'link' })
      expect(await readFile(join(root, 'notes/see.md'), 'utf8')).toBe(note)
      await expect(readFile(join(root, 'topics/see.md'))).rejects.toThrow()
      expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('OUTSIDE')
    } finally {
      await chmod(join(root, 'hidden'), 0o700)
    }
  })

  it('reorganizes a vault whose path is a directory link', async () => {
    const parent = await tempDir('brain-vault-')
    const real = join(parent, 'real')
    const linked = join(parent, 'linked')
    await mkdir(join(real, 'notes'), { recursive: true })
    const note = '# Note\n\nA topic.\n'
    await writeFile(join(real, 'notes/see.md'), note)
    await linkDir(real, linked)
    const result = await migrateBrain(linked, { now: () => new Date('2026-04-02T15:04:05.000Z') })
    expect(result.ok).toBe(true)
    const moved = await readFile(join(real, 'topics/see.md'), 'utf8')
    expect(moved).toContain('A topic.')
    await expect(readFile(join(real, 'notes/see.md'))).rejects.toThrow()
    expect((await lstat(linked)).isSymbolicLink()).toBe(true)
    const backup = join(parent, result.backup ?? '')
    expect((await lstat(backup)).isSymbolicLink()).toBe(false)
    const restored = await restoreBrain(linked)
    expect(restored.ok).toBe(true)
    expect(await readFile(join(real, 'notes/see.md'), 'utf8')).toBe(note)
    expect((await lstat(linked)).isSymbolicLink()).toBe(true)
  })

  it('plans a note when the vault path itself is a directory link', async () => {
    const parent = await tempDir('brain-vault-')
    const real = join(parent, 'real')
    const linked = join(parent, 'linked')
    await mkdir(join(real, 'notes'), { recursive: true })
    await writeFile(join(real, 'notes/see.md'), '# Note\n\nA topic.\n')
    await linkDir(real, linked)
    const plan = await planMigration(linked)
    expect(plan.moves.map((move) => move.from)).toContain('notes/see.md')
  })

  it('sees a cloud partial when the vault path itself is a directory link', async () => {
    const parent = await tempDir('brain-vault-')
    const real = join(parent, 'real')
    const linked = join(parent, 'CloudStorage', 'vault')
    await mkdir(join(real, 'notes'), { recursive: true })
    await writeFile(join(real, 'notes/see conflicted copy.md'), 'partial')
    await mkdir(dirname(linked), { recursive: true })
    await linkDir(real, linked)
    expect(await cloudSyncActive(linked)).toBe(true)
  })

  it('treats a vault path that points at itself as a link', async () => {
    if (process.platform === 'win32') return
    const parent = await tempDir('brain-vault-')
    const root = join(parent, 'vault')
    await symlink(root, root)
    expect(await vaultHasLink(root)).toBe(true)
    const result = await migrateBrain(root, { now: () => new Date('2026-04-02T15:04:05.000Z') })
    expect(result).toMatchObject({ ok: false, error: 'link' })
  })
})
