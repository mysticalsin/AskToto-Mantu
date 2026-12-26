import { lstat, mkdtemp, mkdir, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { staysInside } from './contain'
import { claimRootLock, listFiles, withRootLock, writeText } from './io'
import { migrateBrain, restoreBrain } from './migrate'

vi.mock('electron')

const roots: string[] = []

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

function leafName(path: string): string {
  const parts = path.split(/[/\\]/)
  return parts[parts.length - 1] ?? ''
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map(async (root) => {
      const base = leafName(root)
      const parent = join(root, '..')
      const names = await readdir(parent).catch(() => [] as string[])
      await Promise.all(
        names.filter((name) => name.startsWith(`${base}.backup-`)).map((name) => removeTree(join(parent, name)))
      )
      await removeTree(root)
    })
  )
})

function absent(path: string): Promise<void> {
  return expect(readFile(path)).rejects.toThrow()
}

const WHEN = { now: () => new Date('2026-04-02T15:04:05.000Z') } as const

async function outsideRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'brain-outside-'))
  roots.push(dir)
  return dir
}

/** Directory link. On Windows this is a junction; other platforms use a symlink. */
async function linkDir(target: string, path: string): Promise<void> {
  if (process.platform === 'win32') await symlink(target, path, 'junction')
  else await symlink(target, path)
}

async function linkFile(target: string, path: string): Promise<void> {
  if (process.platform === 'win32') await symlink(target, path, 'file')
  else await symlink(target, path)
}

async function backupNames(root: string): Promise<string[]> {
  const base = root.split(/[/\\]/).pop() ?? ''
  const names = await readdir(join(root, '..')).catch(() => [] as string[])
  return names.filter((name) => name.startsWith(`${base}.backup-`))
}

describe('vault links stay outside the migration', () => {
  it('does not move or delete a note reached through a directory link', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    const keep = 'KEEP\n'
    await writeFile(join(root, 'notes/keep.md'), keep)
    await writeFile(join(outside, 'note.md'), 'OUTSIDE')
    await linkDir(outside, join(root, 'linkdir'))
    const listed = await listFiles(root)
    expect(listed.some((file) => file.rel.includes('linkdir'))).toBe(false)
    expect(listed.reduce((sum, file) => sum + file.bytes, 0)).toBe(Buffer.byteLength(keep))
    const result = await migrateBrain(root, WHEN)
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('OUTSIDE')
    expect(result.ok).toBe(false)
    expect(result.error).toBe('link')
    expect(await readFile(join(root, 'notes/keep.md'), 'utf8')).toBe(keep)
    expect((await lstat(join(root, 'linkdir'))).isSymbolicLink()).toBe(true)
    expect(await backupNames(root)).toEqual([])
    await absent(join(root, '.metis/migration-map.json'))
    await absent(join(root, 'topics/note.md'))
  })

  it('does not follow a relative directory link out of the vault', async () => {
    const parent = await tempRoot()
    const root = join(parent, 'vault')
    const outside = join(parent, 'outside')
    await mkdir(root)
    await mkdir(outside)
    await writeFile(join(outside, 'note.md'), 'OUTSIDE')
    await symlink('../outside', join(root, 'linkdir'))
    const result = await migrateBrain(root, WHEN)
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('OUTSIDE')
    expect(result.ok).toBe(false)
    expect(result.error).toBe('link')
    expect((await lstat(join(root, 'linkdir'))).isSymbolicLink()).toBe(true)
  })

  it('does not rewrite an outside page reached through a topics link', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    const note = '# Note\n\nA topic.\n'
    const page = '# Page\n\nSee [note](../notes/see.md).\n'
    await writeFile(join(root, 'notes/see.md'), note)
    await writeFile(join(outside, 'page.md'), page)
    await linkDir(outside, join(root, 'topics'))
    const result = await migrateBrain(root, WHEN)
    expect(await readFile(join(outside, 'page.md'), 'utf8')).toBe(page)
    expect(result.ok).toBe(false)
    expect(result.error).toBe('link')
    expect(await readFile(join(root, 'notes/see.md'), 'utf8')).toBe(note)
    expect((await lstat(join(root, 'topics'))).isSymbolicLink()).toBe(true)
    const names = await readdir(outside)
    expect(names).toEqual(['page.md'])
  })

  it('does not copy an outside note into topics through a file link', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    await writeFile(join(outside, 'see.md'), 'OUTSIDE')
    await linkFile(join(outside, 'see.md'), join(root, 'notes/see.md'))
    const result = await migrateBrain(root, WHEN)
    expect(await readFile(join(outside, 'see.md'), 'utf8')).toBe('OUTSIDE')
    expect(result.ok).toBe(false)
    expect(result.error).toBe('link')
    await expect(lstat(join(root, 'topics/see.md'))).rejects.toThrow()
    expect((await lstat(join(root, 'notes/see.md'))).isSymbolicLink()).toBe(true)
  })

  it('does not rewrite an outside page behind a foundation file link', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    await mkdir(join(root, 'people'), { recursive: true })
    const note = '# Note\n\nA topic.\n'
    const page = '# Page\n\nSee [note](../notes/see.md).\n'
    await writeFile(join(root, 'notes/see.md'), note)
    await writeFile(join(outside, 'ada.md'), page)
    await linkFile(join(outside, 'ada.md'), join(root, 'people/ada.md'))
    const result = await migrateBrain(root, WHEN)
    expect(await readFile(join(outside, 'ada.md'), 'utf8')).toBe(page)
    expect(result.ok).toBe(false)
    expect(await readFile(join(root, 'notes/see.md'), 'utf8')).toBe(note)
    expect((await lstat(join(root, 'people/ada.md'))).isSymbolicLink()).toBe(true)
  })

  it('does not follow a link nested under a real folder', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    await mkdir(join(root, 'notes/nested'), { recursive: true })
    await writeFile(join(outside, 'note.md'), 'OUTSIDE')
    await linkDir(outside, join(root, 'notes/nested/linkdir'))
    const listed = await listFiles(root)
    expect(listed.some((file) => file.rel.includes('linkdir'))).toBe(false)
    const result = await migrateBrain(root, WHEN)
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('OUTSIDE')
    expect(result.ok).toBe(false)
    expect(result.error).toBe('link')
  })

  it('does not move a real note when a broken link is in the vault', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    const note = '# Note\n\nA topic.\n'
    await writeFile(join(root, 'notes/see.md'), note)
    await linkFile(join(root, 'missing.md'), join(root, 'notes/gone.md'))
    const result = await migrateBrain(root, WHEN)
    expect(result.ok).toBe(false)
    expect(result.error).toBe('link')
    expect(await readFile(join(root, 'notes/see.md'), 'utf8')).toBe(note)
    expect((await lstat(join(root, 'notes/gone.md'))).isSymbolicLink()).toBe(true)
  })

  it('does not follow a link that points at another folder in the vault', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    const note = '# Note\n\nA topic.\n'
    await writeFile(join(root, 'notes/see.md'), note)
    await linkDir(join(root, 'notes'), join(root, 'alias'))
    const result = await migrateBrain(root, WHEN)
    expect(result.ok).toBe(false)
    expect(result.error).toBe('link')
    expect(await readFile(join(root, 'notes/see.md'), 'utf8')).toBe(note)
    expect((await lstat(join(root, 'alias'))).isSymbolicLink()).toBe(true)
  })

  it('does not delete an outside file when restore moves through a directory link', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    await writeFile(join(outside, 'see.md'), 'OUTSIDE')
    await linkDir(outside, join(root, 'topics'))
    await mkdir(join(root, '.metis'), { recursive: true })
    const map = {
      completed: true,
      backup: '',
      backupFiles: 0,
      backupBytes: 0,
      moves: [{ from: 'notes/see.md', to: 'topics/see.md', convert: false, done: true }],
      projections: []
    }
    await writeFile(join(root, '.metis/migration-map.json'), `${JSON.stringify(map)}\n`)
    const result = await restoreBrain(root)
    expect(await readFile(join(outside, 'see.md'), 'utf8')).toBe('OUTSIDE')
    expect(result.ok).toBe(false)
    expect((await lstat(join(root, 'topics'))).isSymbolicLink()).toBe(true)
    const raw = await readFile(join(root, '.metis/migration-map.json'), 'utf8')
    expect(raw).toBe(`${JSON.stringify(map)}\n`)
  })

  it('does not follow a link planted on the metis directory', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    const note = '# Note\n\nA topic.\n'
    await writeFile(join(root, 'notes/see.md'), note)
    await writeFile(join(outside, 'note.md'), 'OUTSIDE')
    await linkDir(outside, join(root, '.metis'))
    const result = await migrateBrain(root, WHEN)
    expect(result.ok).toBe(false)
    expect(result.error).toBe('link')
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('OUTSIDE')
    expect(await readFile(join(root, 'notes/see.md'), 'utf8')).toBe(note)
    expect((await lstat(join(root, '.metis'))).isSymbolicLink()).toBe(true)
  })

  it('does not walk a directory link that points at the vault', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    const note = '# Note\n\nA topic.\n'
    await writeFile(join(root, 'notes/see.md'), note)
    await linkDir(root, join(root, 'loop'))
    const result = await migrateBrain(root, WHEN)
    expect(result.ok).toBe(false)
    expect(result.error).toBe('link')
    expect(await readFile(join(root, 'notes/see.md'), 'utf8')).toBe(note)
    expect((await lstat(join(root, 'loop'))).isSymbolicLink()).toBe(true)
  })

  it('does not delete a file outside the vault when a map path climbs out', async () => {
    const parent = await tempRoot()
    const root = join(parent, 'vault')
    await mkdir(join(root, '.metis'), { recursive: true })
    await writeFile(join(parent, 'note.md'), 'OUTSIDE')
    const map = {
      completed: false,
      backup: '',
      backupFiles: 0,
      backupBytes: 0,
      moves: [{ from: '../note.md', to: 'topics/note.md', convert: false, done: false }],
      projections: []
    }
    await writeFile(join(root, '.metis/migration-map.json'), `${JSON.stringify(map)}\n`)
    const result = await migrateBrain(root, WHEN)
    expect(await readFile(join(parent, 'note.md'), 'utf8')).toBe('OUTSIDE')
    expect(result.ok).toBe(false)
    expect(result.error).toBe('link')
  })

  it('does not write a moved note outside the vault when the destination climbs out', async () => {
    const parent = await tempRoot()
    const root = join(parent, 'vault')
    await mkdir(join(root, 'notes'), { recursive: true })
    await mkdir(join(root, '.metis'), { recursive: true })
    const note = '# Note\n\nA topic.\n'
    await writeFile(join(root, 'notes/see.md'), note)
    const map = {
      completed: false,
      backup: '',
      backupFiles: 0,
      backupBytes: 0,
      moves: [{ from: 'notes/see.md', to: '../stolen.md', convert: false, done: false }],
      projections: []
    }
    await writeFile(join(root, '.metis/migration-map.json'), `${JSON.stringify(map)}\n`)
    const result = await migrateBrain(root, WHEN)
    expect(result.ok).toBe(false)
    expect(result.error).toBe('link')
    expect(await readFile(join(root, 'notes/see.md'), 'utf8')).toBe(note)
    await absent(join(parent, 'stolen.md'))
  })

  it('does not follow a backup directory link', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    await mkdir(join(root, '.metis'), { recursive: true })
    const note = '# Note\n\nA topic.\n'
    await writeFile(join(root, 'notes/see.md'), note)
    await writeFile(join(outside, 'see.md'), 'OUTSIDE')
    const backup = `${root.split(/[/\\]/).pop()}.backup-link`
    await linkDir(outside, join(root, '..', backup))
    const map = {
      completed: false,
      backup,
      backupFiles: 1,
      backupBytes: 1,
      moves: [{ from: 'notes/see.md', to: 'topics/see.md', convert: false, done: false }],
      projections: []
    }
    await writeFile(join(root, '.metis/migration-map.json'), `${JSON.stringify(map)}\n`)
    const result = await migrateBrain(root, WHEN)
    expect(await readFile(join(outside, 'see.md'), 'utf8')).toBe('OUTSIDE')
    expect(result).toMatchObject({ ok: false, error: 'link' })
    expect(await readFile(join(root, 'notes/see.md'), 'utf8')).toBe(note)
    expect((await lstat(join(root, '..', backup))).isSymbolicLink()).toBe(true)
  })

  it('does not create a page outside a brain that does not exist yet', async () => {
    const folder = await tempRoot()
    const root = join(folder, '.brain')
    const outside = await outsideRoot()
    const write = withRootLock(root, () => writeText(join(outside, 'note.md'), 'OUTSIDE'))
    await expect(write).rejects.toThrow(/vault-escape/)
    await absent(join(outside, 'note.md'))
    await expect(lstat(root)).rejects.toThrow()
  })

  it('does not read a backup name that climbs out', async () => {
    const grand = await tempRoot()
    const root = join(grand, 'parent', 'vault')
    await mkdir(join(root, '.metis'), { recursive: true })
    await writeFile(join(grand, 'note.md'), 'OUTSIDE')
    const map = { completed: true, backup: '..', backupFiles: 1, backupBytes: 7,
      moves: [{ from: 'note.md', to: 'topics/note.md', convert: false, done: true }], projections: [] }
    await writeFile(join(root, '.metis/migration-map.json'), `${JSON.stringify(map)}\n`)
    const result = await restoreBrain(root)
    expect(await readFile(join(grand, 'note.md'), 'utf8')).toBe('OUTSIDE')
    await absent(join(root, 'note.md'))
    await absent(join(root, 'topics/note.md'))
    expect(result).toMatchObject({ ok: false, error: 'backup' })
  })

  it('rejects a sibling prefix and a parent escape on both path styles', () => {
    expect(staysInside('/vault', '/vault')).toBe(true)
    expect(staysInside('/vault', '/vault/notes/a.md')).toBe(true)
    expect(staysInside('/vault', '/vault-evil/a.md')).toBe(false)
    expect(staysInside('/vault', '/other/a.md')).toBe(false)
    expect(staysInside('C:\\vault', 'C:\\vault')).toBe(true)
    expect(staysInside('C:\\vault', 'C:\\vault\\notes\\a.md')).toBe(true)
    expect(staysInside('C:\\vault', 'C:\\vault-evil\\a.md')).toBe(false)
    expect(staysInside('C:\\vault', 'D:\\vault\\a.md')).toBe(false)
    expect(staysInside('\\\\server\\vault', '\\\\server\\vault\\a.md')).toBe(true)
    expect(staysInside('\\\\server\\vault', '\\\\server\\other\\a.md')).toBe(false)
  })

  it('does not move a real note when a directory link is broken', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    const note = '# Note\n\nA topic.\n'
    await writeFile(join(root, 'notes/see.md'), note)
    await linkDir(join(root, 'missing-dir'), join(root, 'linkdir'))
    const result = await migrateBrain(root, WHEN)
    expect(result).toMatchObject({ ok: false, error: 'link' })
    expect(await readFile(join(root, 'notes/see.md'), 'utf8')).toBe(note)
    expect((await lstat(join(root, 'linkdir'))).isSymbolicLink()).toBe(true)
  })

  it('does not delete an empty outside file behind a file link', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    await writeFile(join(outside, 'see.md'), '')
    await linkFile(join(outside, 'see.md'), join(root, 'notes/see.md'))
    const result = await migrateBrain(root, WHEN)
    expect(result).toMatchObject({ ok: false, error: 'link' })
    expect(await readFile(join(outside, 'see.md'), 'utf8')).toBe('')
    expect((await lstat(join(root, 'notes/see.md'))).isSymbolicLink()).toBe(true)
    await expect(lstat(join(root, 'topics/see.md'))).rejects.toThrow()
  })

  it('keeps the outside note when two reorganizes see the same directory link', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    await writeFile(join(root, 'notes/see.md'), '# Note\n\nA topic.\n')
    await writeFile(join(outside, 'note.md'), 'OUTSIDE')
    await linkDir(outside, join(root, 'linkdir'))
    const [first, second] = await Promise.all([migrateBrain(root, WHEN), migrateBrain(root, WHEN)])
    expect(first).toMatchObject({ ok: false, error: 'link' })
    expect(second).toMatchObject({ ok: false, error: 'link' })
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('OUTSIDE')
    expect((await lstat(join(root, 'linkdir'))).isSymbolicLink()).toBe(true)
    await expect(readFile(join(root, 'topics/note.md'))).rejects.toThrow()
  })

  it('does not list files through a directory link passed as the root', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    await writeFile(join(outside, 'note.md'), 'OUTSIDE')
    const link = join(root, 'linkdir')
    await linkDir(outside, link)
    expect(await listFiles(link)).toEqual([])
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('OUTSIDE')
  })

  it('does not follow an inner link when the vault path itself is a link', async () => {
    const parent = await tempRoot()
    const real = join(parent, 'real')
    const linked = join(parent, 'linked')
    const outside = await outsideRoot()
    await mkdir(join(real, 'notes'), { recursive: true })
    const note = '# Note\n\nA topic.\n'
    await writeFile(join(real, 'notes/see.md'), note)
    await writeFile(join(outside, 'note.md'), 'OUTSIDE')
    await linkDir(outside, join(real, 'notes/linkdir'))
    await linkDir(real, linked)
    const result = await migrateBrain(linked, WHEN)
    expect(result).toMatchObject({ ok: false, error: 'link' })
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('OUTSIDE')
    expect(await readFile(join(real, 'notes/see.md'), 'utf8')).toBe(note)
    expect((await lstat(linked)).isSymbolicLink()).toBe(true)
    expect((await lstat(join(real, 'notes/linkdir'))).isSymbolicLink()).toBe(true)
  })

  it('does not change outside bytes that are not utf-8', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    const raw = Buffer.from([0xff, 0xfe, 0x00, 0x41])
    await mkdir(join(root, 'notes'), { recursive: true })
    await writeFile(join(root, 'notes/keep.md'), 'KEEP\n')
    await writeFile(join(outside, 'note.md'), raw)
    await linkDir(outside, join(root, 'linkdir'))
    const result = await migrateBrain(root, WHEN)
    expect(result).toMatchObject({ ok: false, error: 'link' })
    expect(Buffer.compare(await readFile(join(outside, 'note.md')), raw)).toBe(0)
    expect(await readFile(join(root, 'notes/keep.md'), 'utf8')).toBe('KEEP\n')
  })

  it('does not follow a directory link when the migration map is not json', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    await mkdir(join(root, '.metis'), { recursive: true })
    const note = '# Note\n\nA topic.\n'
    await writeFile(join(root, 'notes/see.md'), note)
    await writeFile(join(outside, 'note.md'), 'OUTSIDE')
    await writeFile(join(root, '.metis/migration-map.json'), '{')
    await linkDir(outside, join(root, 'linkdir'))
    const result = await migrateBrain(root, WHEN)
    expect(result).toMatchObject({ ok: false, error: 'link' })
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('OUTSIDE')
    expect(await readFile(join(root, '.metis/migration-map.json'), 'utf8')).toBe('{')
    expect(await readFile(join(root, 'notes/see.md'), 'utf8')).toBe(note)
  })

  it('does not read or rewrite a migration map that is a file link', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    await mkdir(join(root, '.metis'), { recursive: true })
    const note = '# Note\n\nA topic.\n'
    const map = '{"completed":false}\n'
    await writeFile(join(root, 'notes/see.md'), note)
    await writeFile(join(outside, 'migration-map.json'), map)
    await linkFile(join(outside, 'migration-map.json'), join(root, '.metis/migration-map.json'))
    const result = await migrateBrain(root, WHEN)
    expect(result).toMatchObject({ ok: false, error: 'link' })
    expect(await readFile(join(outside, 'migration-map.json'), 'utf8')).toBe(map)
    expect(await readFile(join(root, 'notes/see.md'), 'utf8')).toBe(note)
    expect((await lstat(join(root, '.metis/migration-map.json'))).isSymbolicLink()).toBe(true)
  })

  it('does not create topics from a vault that only holds a file link', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    await writeFile(join(outside, 'see.md'), 'OUTSIDE')
    await linkFile(join(outside, 'see.md'), join(root, 'see.md'))
    const result = await migrateBrain(root, WHEN)
    expect(result).toMatchObject({ ok: false, error: 'link' })
    expect(await readFile(join(outside, 'see.md'), 'utf8')).toBe('OUTSIDE')
    expect((await lstat(join(root, 'see.md'))).isSymbolicLink()).toBe(true)
    await expect(lstat(join(root, 'topics'))).rejects.toThrow()
  })

  it('does not create topics when the only extra entry is an empty directory link', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    const note = '# Note\n\nA topic.\n'
    await writeFile(join(root, 'notes/see.md'), note)
    await linkDir(outside, join(root, 'linkdir'))
    const result = await migrateBrain(root, WHEN)
    expect(result).toMatchObject({ ok: false, error: 'link' })
    expect(await readFile(join(root, 'notes/see.md'), 'utf8')).toBe(note)
    expect(await readdir(outside)).toEqual([])
    expect((await lstat(join(root, 'linkdir'))).isSymbolicLink()).toBe(true)
  })

  it('does not create a lock inside a directory a metis link points at', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    await writeFile(join(outside, 'note.md'), 'OUTSIDE')
    await linkDir(outside, join(root, '.metis'))
    await expect(claimRootLock(root)).rejects.toThrow(/vault-escape/)
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('OUTSIDE')
    expect((await lstat(join(root, '.metis'))).isSymbolicLink()).toBe(true)
    await expect(lstat(join(outside, 'root.lock'))).rejects.toThrow()
  })

  it('does not remove a lock symlink or the directory it points at', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    await mkdir(join(root, '.metis'), { recursive: true })
    await writeFile(join(outside, 'pid'), 'not-a-pid\n')
    await writeFile(join(outside, 'note.md'), 'OUTSIDE')
    const old = new Date(Date.now() - 10_000)
    await utimes(outside, old, old)
    await linkDir(outside, join(root, '.metis/root.lock'))
    await expect(claimRootLock(root)).rejects.toThrow(/vault-escape/)
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('OUTSIDE')
    expect(await readFile(join(outside, 'pid'), 'utf8')).toBe('not-a-pid\n')
    expect((await lstat(join(root, '.metis/root.lock'))).isSymbolicLink()).toBe(true)
    expect((await readdir(outside)).sort()).toEqual(['note.md', 'pid'])
  })

  it('does not read or remove a lock pid that is a file link', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    await mkdir(join(root, '.metis/root.lock'), { recursive: true })
    await writeFile(join(outside, 'pid'), 'not-a-pid\n')
    await linkFile(join(outside, 'pid'), join(root, '.metis/root.lock/pid'))
    const old = new Date(Date.now() - 10_000)
    await utimes(join(root, '.metis/root.lock'), old, old)
    await expect(claimRootLock(root)).rejects.toThrow(/vault-escape/)
    expect(await readFile(join(outside, 'pid'), 'utf8')).toBe('not-a-pid\n')
    expect((await lstat(join(root, '.metis/root.lock/pid'))).isSymbolicLink()).toBe(true)
  })

  it('does not delete a lock directory that also holds a file link', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    const dir = join(root, '.metis/root.lock')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'pid'), 'not-a-pid\n')
    await writeFile(join(outside, 'note.md'), 'OUTSIDE')
    await linkFile(join(outside, 'note.md'), join(dir, 'extra'))
    const old = new Date(Date.now() - 10_000)
    await utimes(dir, old, old)
    await expect(claimRootLock(root)).rejects.toThrow(/vault-escape/)
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('OUTSIDE')
    expect((await lstat(join(dir, 'extra'))).isSymbolicLink()).toBe(true)
    expect(await readFile(join(dir, 'pid'), 'utf8')).toBe('not-a-pid\n')
  })

  it('names the backup when a later batch escapes through a new link', async () => {
    const root = await tempRoot()
    const outside = await outsideRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    await writeFile(join(root, 'notes/one.md'), '# One\n\nA topic.\n')
    await writeFile(join(root, 'notes/two.md'), '# Two\n\nA topic.\n')
    await writeFile(join(outside, 'note.md'), 'OUTSIDE')
    let armed = false
    const result = await migrateBrain(root, {
      ...WHEN,
      batchSize: 1,
      afterBatch: async () => {
        if (armed) return
        armed = true
        await rm(join(root, 'topics'), { recursive: true, force: true })
        await linkDir(outside, join(root, 'topics'))
      }
    })
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('OUTSIDE')
    expect((await lstat(join(root, 'topics'))).isSymbolicLink()).toBe(true)
    expect(await readdir(outside)).toEqual(['note.md'])
    expect(result).toMatchObject({ ok: false, error: 'link' })
    expect(result.backup).toMatch(/\.backup-/)
  })
})
