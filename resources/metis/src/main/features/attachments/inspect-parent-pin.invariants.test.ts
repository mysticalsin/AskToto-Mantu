import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inspectFile } from './inspect'

const pin = vi.hoisted(() => ({
  claimed: '',
  swapped: '',
  lieParent: '',
  /** First parent lstat that lies. 1 is the check before the read. */
  lieFrom: 1,
  parentLstats: 0,
  failParent: '',
  failWith: undefined as unknown,
  /** Parent lstat count at which the directory vanishes. 0 leaves lstat alone. */
  throwFrom: 0,
  opens: [] as string[]
}))

const PARENT_OPEN_FAILURES: ReadonlyArray<readonly [string, unknown]> = [
  ['EACCES', Object.assign(new Error('parent open failed'), { code: 'EACCES' })],
  ['ENOENT', Object.assign(new Error('parent open failed'), { code: 'ENOENT' })],
  ['EPERM', Object.assign(new Error('parent open failed'), { code: 'EPERM' })],
  ['EISDIR', Object.assign(new Error('parent open failed'), { code: 'EISDIR' })],
  ['ENOTDIR', Object.assign(new Error('parent open failed'), { code: 'ENOTDIR' })],
  ['EIO', Object.assign(new Error('parent open failed'), { code: 'EIO' })],
  ['no-code', new Error('parent open failed')],
  ['non-error', 'denied'],
  ['undefined-throw', undefined]
]

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  return {
    ...actual,
    open: (path: Parameters<typeof actual.open>[0], flags?: Parameters<typeof actual.open>[1]) => {
      const text = String(path)
      pin.opens.push(text)
      if (pin.failParent && text === pin.failParent) return Promise.reject(pin.failWith)
      const target = text === pin.claimed && pin.swapped ? pin.swapped : path
      return actual.open(target, flags)
    },
    lstat: async (path: Parameters<typeof actual.lstat>[0]) => {
      const value = await actual.lstat(path)
      if (!pin.lieParent || String(path) !== pin.lieParent) return value
      pin.parentLstats += 1
      if (pin.throwFrom > 0 && pin.parentLstats >= pin.throwFrom) {
        throw Object.assign(new Error('parent vanished'), { code: 'ENOENT' })
      }
      if (pin.parentLstats < pin.lieFrom) return value
      return new Proxy(value, {
        get(target, prop, receiver) {
          if (prop === 'ino') return Number(target.ino) + 1
          const got = Reflect.get(target, prop, receiver)
          return typeof got === 'function' ? got.bind(target) : got
        }
      })
    }
  }
})

const dirs: string[] = []

afterEach(async () => {
  pin.claimed = ''
  pin.swapped = ''
  pin.lieParent = ''
  pin.lieFrom = 1
  pin.parentLstats = 0
  pin.failParent = ''
  pin.failWith = undefined
  pin.throwFrom = 0
  pin.opens = []
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('INV-49 parent pin', () => {
  it('INV-49 SUSPECT a parent symlink swapped after realpath is not the file that is read', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'inspect-pin-')))
    dirs.push(root)
    const safe = join(root, 'safe')
    const other = join(root, 'other')
    await mkdir(safe)
    await mkdir(other)
    await writeFile(join(safe, 'note.txt'), 'SAFE-LEAF')
    await writeFile(join(other, 'note.txt'), 'SWAPPED-LEAF')
    const link = join(root, 'link')
    await symlink(safe, link)
    const claimed = join(link, 'note.txt')
    pin.claimed = claimed
    pin.swapped = join(other, 'note.txt')
    const result = await inspectFile(claimed)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.data.toString()).toBe('SAFE-LEAF')
  })

  it('INV-49 a resolved parent whose inode changes before the read is refused', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'inspect-ino-')))
    dirs.push(root)
    const safe = join(root, 'safe')
    await mkdir(safe)
    await writeFile(join(safe, 'note.txt'), 'SAFE-LEAF')
    pin.lieParent = safe
    const result = await inspectFile(join(safe, 'note.txt'))
    expect(result).toMatchObject({ ok: false, reason: 'unreadable' })
  })

  it.each(PARENT_OPEN_FAILURES)(
    'INV-49 parent open failure %s refuses the read and does not open the leaf',
    async (_label, failure) => {
      const root = await realpath(await mkdtemp(join(tmpdir(), 'inspect-parent-fail-')))
      dirs.push(root)
      const safe = join(root, 'safe')
      await mkdir(safe)
      await writeFile(join(safe, 'note.txt'), 'PIN-LEAF')
      const leaf = join(safe, 'note.txt')
      pin.failParent = safe
      pin.failWith = failure
      pin.opens = []
      const result = await inspectFile(leaf)
      expect(result).toEqual({ ok: false, reason: 'unreadable', name: 'note.txt' })
      expect(pin.opens).not.toContain(leaf)
    }
  )

  it('INV-49 a parent inode that changes after the read is not returned', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'inspect-after-')))
    dirs.push(root)
    const safe = join(root, 'safe')
    await mkdir(safe)
    await writeFile(join(safe, 'note.txt'), 'PIN-LEAF')
    pin.lieParent = safe
    pin.lieFrom = 2
    const result = await inspectFile(join(safe, 'note.txt'))
    expect(result).toEqual({ ok: false, reason: 'unreadable', name: 'note.txt' })
  })

  it('INV-49 an empty leaf is unreadable when the parent directory cannot be opened', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'inspect-empty-parent-')))
    dirs.push(root)
    const safe = join(root, 'safe')
    await mkdir(safe)
    const leaf = join(safe, 'note.txt')
    await writeFile(leaf, '')
    pin.failParent = safe
    pin.failWith = Object.assign(new Error('parent open failed'), { code: 'EACCES' })
    pin.opens = []
    const result = await inspectFile(leaf)
    expect(result).toEqual({ ok: false, reason: 'unreadable', name: 'note.txt' })
    expect(pin.opens).not.toContain(leaf)
  })

  it('INV-49 a leaf over the turn budget is unreadable when the parent directory cannot be opened', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'inspect-budget-parent-')))
    dirs.push(root)
    const safe = join(root, 'safe')
    await mkdir(safe)
    const leaf = join(safe, 'note.txt')
    await writeFile(leaf, Buffer.alloc(1000, 97))
    pin.failParent = safe
    pin.failWith = Object.assign(new Error('parent open failed'), { code: 'ENOENT' })
    pin.opens = []
    const result = await inspectFile(leaf, () => false, 999)
    expect(result).toEqual({ ok: false, reason: 'unreadable', name: 'note.txt' })
    expect(pin.opens).not.toContain(leaf)
  })

  it('INV-49 an image leaf is unreadable when the parent directory cannot be opened', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'inspect-image-parent-')))
    dirs.push(root)
    const safe = join(root, 'safe')
    await mkdir(safe)
    const leaf = join(safe, 'shot.png')
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
    await writeFile(leaf, png)
    pin.failParent = safe
    pin.failWith = Object.assign(new Error('parent open failed'), { code: 'EACCES' })
    pin.opens = []
    const result = await inspectFile(leaf)
    expect(result).toEqual({ ok: false, reason: 'unreadable', name: 'shot.png' })
    expect(pin.opens).not.toContain(leaf)
  })

  it('INV-49 a script wearing a text name is unreadable when the parent directory cannot be opened', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'inspect-script-parent-')))
    dirs.push(root)
    const safe = join(root, 'safe')
    await mkdir(safe)
    const leaf = join(safe, 'note.txt')
    await writeFile(leaf, '#!/bin/sh\nprintf ok\n')
    pin.failParent = safe
    pin.failWith = Object.assign(new Error('parent open failed'), { code: 'EPERM' })
    pin.opens = []
    const result = await inspectFile(leaf)
    expect(result).toEqual({ ok: false, reason: 'unreadable', name: 'note.txt' })
    expect(pin.opens).not.toContain(leaf)
  })

  it('INV-49 a parent that vanishes after the read is not returned', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'inspect-vanish-')))
    dirs.push(root)
    const safe = join(root, 'safe')
    await mkdir(safe)
    await writeFile(join(safe, 'note.txt'), 'PIN-LEAF')
    pin.lieParent = safe
    pin.lieFrom = 99
    pin.throwFrom = 2
    const result = await inspectFile(join(safe, 'note.txt'))
    expect(result).toEqual({ ok: false, reason: 'unreadable', name: 'note.txt' })
  })
})
