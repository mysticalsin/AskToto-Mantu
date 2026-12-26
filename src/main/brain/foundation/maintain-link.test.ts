import { lstat, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { foundationStatus, scheduleFoundationMigration, startReorganize, startRestore } from './maintain'

vi.mock('electron')

const roots: string[] = []
const NOTE = '# Note\n\nA topic.\n'

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'brain-structure-'))
  roots.push(root)
  return root
}

async function removeTree(path: string): Promise<void> {
  let last: unknown
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await rm(path, { recursive: true, force: true })
      return
    } catch (err) {
      last = err
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return
      if (code !== 'ENOTEMPTY' && code !== 'EBUSY') throw err
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  throw last
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTree(root)))
})

async function outsideRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'brain-outside-'))
  roots.push(dir)
  return dir
}

async function linkDir(target: string, path: string): Promise<void> {
  if (process.platform === 'win32') await symlink(target, path, 'junction')
  else await symlink(target, path)
}

async function linkFile(target: string, path: string): Promise<void> {
  if (process.platform === 'win32') await symlink(target, path, 'file')
  else await symlink(target, path)
}

async function meetingsBrain(): Promise<{ folder: string; root: string }> {
  const folder = await tempRoot()
  const root = join(folder, '.brain')
  await mkdir(root, { recursive: true })
  return { folder, root }
}

async function backupNames(root: string): Promise<string[]> {
  const base = root.split(/[/\\]/).pop() ?? ''
  const names = await readdir(join(root, '..')).catch(() => [] as string[])
  return names.filter((name) => name.startsWith(`${base}.backup-`))
}

describe('startup does not follow a vault link', () => {
  it('does not parse an outside map through a metis directory link', async () => {
    const { folder, root } = await meetingsBrain()
    const outside = await outsideRoot()
    const map = '{\n'
    await writeFile(join(outside, 'migration-map.json'), map)
    await writeFile(join(outside, 'note.md'), 'OUTSIDE')
    await linkDir(outside, join(root, '.metis'))
    await mkdir(join(root, 'notes'), { recursive: true })
    await writeFile(join(root, 'notes/see.md'), NOTE)
    await scheduleFoundationMigration({ meetingsFolder: folder })
    expect((await readdir(outside)).sort()).toEqual(['migration-map.json', 'note.md'])
    expect(await readFile(join(outside, 'migration-map.json'), 'utf8')).toBe(map)
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('OUTSIDE')
    expect(await readFile(join(root, 'notes/see.md'), 'utf8')).toBe(NOTE)
    await expect(lstat(join(root, 'topics'))).rejects.toThrow()
    expect((await lstat(join(root, '.metis'))).isSymbolicLink()).toBe(true)
    expect(await backupNames(root)).toEqual([])
    const status = await foundationStatus({ meetingsFolder: folder })
    expect(status.ok).toBe(false)
    expect(status.error).toBe('link')
    expect(status.line).toBe('Could not reorganize the brain.')
    expect(JSON.stringify(status)).not.toContain('OUTSIDE')
    expect(JSON.stringify(status)).not.toContain(folder)
  })

  it('does not parse an outside map through a file link', async () => {
    const { folder, root } = await meetingsBrain()
    const outside = await outsideRoot()
    const map = '{"completed":false}\n'
    await mkdir(join(root, '.metis'), { recursive: true })
    await mkdir(join(root, 'notes'), { recursive: true })
    await writeFile(join(root, 'notes/see.md'), NOTE)
    await writeFile(join(outside, 'migration-map.json'), map)
    await linkFile(join(outside, 'migration-map.json'), join(root, '.metis/migration-map.json'))
    await scheduleFoundationMigration({ meetingsFolder: folder })
    expect(await readFile(join(outside, 'migration-map.json'), 'utf8')).toBe(map)
    expect(await readFile(join(root, 'notes/see.md'), 'utf8')).toBe(NOTE)
    await expect(lstat(join(root, 'topics'))).rejects.toThrow()
    expect((await lstat(join(root, '.metis/migration-map.json'))).isSymbolicLink()).toBe(true)
    expect(await backupNames(root)).toEqual([])
    const status = await foundationStatus({ meetingsFolder: folder })
    expect(status.ok).toBe(false)
    expect(status.error).toBe('link')
    expect(status.line).toBe('Could not reorganize the brain.')
    expect(JSON.stringify(status)).not.toContain(folder)
  })

  it('reports a closed failure when local notes are pending behind a metis link', async () => {
    const { folder, root } = await meetingsBrain()
    const outside = await outsideRoot()
    const map = '{"restored":true}\n'
    await writeFile(join(outside, 'migration-map.json'), map)
    await writeFile(join(outside, 'note.md'), 'OUTSIDE')
    await linkDir(outside, join(root, '.metis'))
    await mkdir(join(root, 'notes'), { recursive: true })
    await writeFile(join(root, 'notes/see.md'), NOTE)
    await scheduleFoundationMigration({ meetingsFolder: folder })
    const status = await foundationStatus({ meetingsFolder: folder })
    expect(status.ok).toBe(false)
    expect(status.error).toBe('link')
    expect(status.line).toBe('Could not reorganize the brain.')
    expect(status.line).not.toContain('incomplete')
    expect(status.progress).toBe('')
    expect(await readFile(join(outside, 'migration-map.json'), 'utf8')).toBe(map)
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('OUTSIDE')
    expect(await readFile(join(root, 'notes/see.md'), 'utf8')).toBe(NOTE)
    await expect(lstat(join(root, 'topics'))).rejects.toThrow()
    expect(await backupNames(root)).toEqual([])
    expect((await lstat(join(root, '.metis'))).isSymbolicLink()).toBe(true)
    expect(JSON.stringify(status)).not.toContain('OUTSIDE')
    expect(JSON.stringify(status)).not.toContain(folder)
  })
})

describe('reorganize and restore stop on a link', () => {
  it('does not move a note or an outside file when reorganize hits a directory link', async () => {
    const { folder, root } = await meetingsBrain()
    const outside = await outsideRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    await writeFile(join(root, 'notes/see.md'), NOTE)
    await writeFile(join(outside, 'note.md'), 'OUTSIDE')
    await linkDir(outside, join(root, 'linkdir'))
    const view = await startReorganize({ meetingsFolder: folder })
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('OUTSIDE')
    expect(await readFile(join(root, 'notes/see.md'), 'utf8')).toBe(NOTE)
    expect((await lstat(join(root, 'linkdir'))).isSymbolicLink()).toBe(true)
    expect(await backupNames(root)).toEqual([])
    expect(view).toMatchObject({
      ok: false,
      error: 'link',
      line: 'Could not reorganize the brain.',
      progress: ''
    })
    expect(view.line).not.toContain('incomplete')
    const status = await foundationStatus({ meetingsFolder: folder })
    expect(status.line).toBe(view.line)
    expect(status.error).toBe('link')
    expect(status.progress).toBe('')
    expect(JSON.stringify(status)).not.toContain(folder)
  })

  it('does not restore through a directory link', async () => {
    const { folder, root } = await meetingsBrain()
    const outside = await outsideRoot()
    await writeFile(join(outside, 'note.md'), 'OUTSIDE')
    await linkDir(outside, join(root, 'linkdir'))
    const view = await startRestore({ meetingsFolder: folder })
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('OUTSIDE')
    expect((await lstat(join(root, 'linkdir'))).isSymbolicLink()).toBe(true)
    expect(await backupNames(root)).toEqual([])
    expect(view).toMatchObject({
      ok: false,
      error: 'link',
      line: 'Could not restore the previous layout.',
      progress: ''
    })
    expect(view.line).not.toContain('incomplete')
    const status = await foundationStatus({ meetingsFolder: folder })
    expect(status.line).toBe(view.line)
    expect(status.error).toBe('link')
    expect(JSON.stringify(status)).not.toContain('OUTSIDE')
  })

  it('stops when the brain root is a symlink that still contains an inner link', async () => {
    const folder = await tempRoot()
    const real = await tempRoot()
    const outside = await outsideRoot()
    await mkdir(join(real, 'notes'), { recursive: true })
    await writeFile(join(real, 'notes/see.md'), NOTE)
    await writeFile(join(outside, 'note.md'), 'OUTSIDE')
    await linkDir(outside, join(real, 'linkdir'))
    await linkDir(real, join(folder, '.brain'))
    const view = await startReorganize({ meetingsFolder: folder })
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('OUTSIDE')
    expect(await readFile(join(real, 'notes/see.md'), 'utf8')).toBe(NOTE)
    expect(view.error).toBe('link')
    expect(view.line).toBe('Could not reorganize the brain.')
    expect((await lstat(join(folder, '.brain'))).isSymbolicLink()).toBe(true)
    expect((await lstat(join(real, 'linkdir'))).isSymbolicLink()).toBe(true)
    expect(await backupNames(real)).toEqual([])
  })

  it('does not follow a relative directory link out of the vault', async () => {
    const parent = await tempRoot()
    const folder = join(parent, 'meetings')
    const outside = join(parent, 'outside')
    const root = join(folder, '.brain')
    await mkdir(root, { recursive: true })
    await mkdir(outside)
    await mkdir(join(root, 'notes'), { recursive: true })
    await writeFile(join(root, 'notes/see.md'), NOTE)
    await writeFile(join(outside, 'note.md'), 'OUTSIDE')
    if (process.platform === 'win32') await symlink('../../outside', join(root, 'linkdir'), 'junction')
    else await symlink('../../outside', join(root, 'linkdir'))
    const view = await startReorganize({ meetingsFolder: folder })
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('OUTSIDE')
    expect(await readFile(join(root, 'notes/see.md'), 'utf8')).toBe(NOTE)
    expect((await lstat(join(root, 'linkdir'))).isSymbolicLink()).toBe(true)
    expect(view.error).toBe('link')
    expect(view.line).toBe('Could not reorganize the brain.')
  })

  it('stops on a dangling file link and leaves the vault unmoved', async () => {
    const { folder, root } = await meetingsBrain()
    const outside = await outsideRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    await linkFile(join(outside, 'missing.md'), join(root, 'notes/see.md'))
    const view = await startReorganize({ meetingsFolder: folder })
    await expect(readFile(join(outside, 'missing.md'))).rejects.toThrow()
    expect((await lstat(join(root, 'notes/see.md'))).isSymbolicLink()).toBe(true)
    await expect(lstat(join(root, 'topics'))).rejects.toThrow()
    expect(await backupNames(root)).toEqual([])
    expect(view.error).toBe('link')
    expect(view.line).toBe('Could not reorganize the brain.')
    expect(view.progress).toBe('')
  })
})
