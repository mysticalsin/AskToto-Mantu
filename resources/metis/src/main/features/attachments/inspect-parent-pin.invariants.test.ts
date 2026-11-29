import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inspectFile } from './inspect'

const pin = vi.hoisted(() => ({ claimed: '', swapped: '', lieParent: '' }))

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  return {
    ...actual,
    open: (path: Parameters<typeof actual.open>[0], flags?: Parameters<typeof actual.open>[1]) => {
      const target = String(path) === pin.claimed && pin.swapped ? pin.swapped : path
      return actual.open(target, flags)
    },
    lstat: async (path: Parameters<typeof actual.lstat>[0]) => {
      const value = await actual.lstat(path)
      if (!pin.lieParent || String(path) !== pin.lieParent) return value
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
})
