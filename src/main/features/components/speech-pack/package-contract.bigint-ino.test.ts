import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const inodeOverrides = new Map<string, bigint>()
let swapAfterRead: { path: string; nextIno: bigint; readsSeen: number } | null = null

function wrapStat<T extends object>(realStat: T, fakeIno: bigint, useBigInt: boolean): T {
  return new Proxy(realStat, {
    get(target, prop) {
      if (prop === 'dev') return useBigInt ? 1n : 1
      if (prop === 'ino') return useBigInt ? fakeIno : Number(fakeIno)
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
}

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    async lstat(path: Parameters<typeof actual.lstat>[0], options?: { bigint?: boolean }) {
      const result = await actual.lstat(path, options as never)
      const key = String(path)
      let fakeIno = inodeOverrides.get(key)
      if (swapAfterRead && key === swapAfterRead.path && swapAfterRead.readsSeen > 0) {
        fakeIno = swapAfterRead.nextIno
      }
      if (fakeIno === undefined) return result
      const useBigInt = Boolean(options?.bigint)
      return wrapStat(result, fakeIno, useBigInt)
    },
    async open(
      path: Parameters<typeof actual.open>[0],
      flags?: Parameters<typeof actual.open>[1],
      mode?: Parameters<typeof actual.open>[2]
    ) {
      const handle = await actual.open(path, flags, mode)
      const key = String(path)
      const fakeIno = inodeOverrides.get(key)
      if (fakeIno === undefined) return handle
      return new Proxy(handle, {
        get(target, prop) {
          if (prop === 'stat') {
            return async (opts?: { bigint?: boolean }) => {
              const st = await target.stat(opts as never)
              const useBigInt = Boolean(opts?.bigint)
              return wrapStat(st, fakeIno, useBigInt)
            }
          }
          if (prop === 'read') {
            return async (...args: unknown[]) => {
              const res = await Reflect.apply(target.read, target, args)
              if (swapAfterRead && key === swapAfterRead.path) swapAfterRead.readsSeen += 1
              return res
            }
          }
          const value = Reflect.get(target, prop, target)
          return typeof value === 'function' ? value.bind(target) : value
        }
      })
    }
  }
})

import { readPackageRuntimeContract, type PackageInventoryV1 } from './package-contract'

// Adjacent 64-bit NTFS FRNs above 2^53 whose IEEE-754 float64 Number() projections collide.
const LISTED_INO = 72057594038002496n
const ADJACENT_INO = 72057594038002497n

const roots: string[] = []

async function createStage(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'metis-pkg-bigint-'))
  roots.push(root)
  const profileBytes = Buffer.from(JSON.stringify({ schema: 1, profile: 'lean' }) + '\n')
  const listedBytes = Buffer.from('verified payload\n')
  await writeFile(join(root, 'speech-pack-profile.json'), profileBytes)
  await mkdir(dirname(join(root, 'operator', 'note.txt')), { recursive: true })
  await writeFile(join(root, 'operator', 'note.txt'), listedBytes)
  const coreFiles = [
    {
      path: 'operator/note.txt',
      bytes: listedBytes.byteLength,
      sha256: createHash('sha256').update(listedBytes).digest('hex')
    },
    {
      path: 'speech-pack-profile.json',
      bytes: profileBytes.byteLength,
      sha256: createHash('sha256').update(profileBytes).digest('hex')
    }
  ]
  const payload = {
    schema: 1 as const,
    profile: 'lean' as const,
    platform: 'darwin' as const,
    arch: 'arm64' as const,
    appVersion: '2.12.1',
    electronVersion: '43.8.3',
    sourceCommit: 'b'.repeat(40),
    coreFiles
  }
  const identity = createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex')
  const inventory: PackageInventoryV1 = { ...payload, identity }
  await writeFile(join(root, 'package-inventory.json'), JSON.stringify(inventory) + '\n')
  return root
}

const contractOptions = (root: string) => ({
  resourcesRoot: root,
  compiledProfile: 'lean' as const,
  appVersion: '2.12.1',
  platform: 'darwin' as const,
  arch: 'arm64' as const,
  electronVersion: '43.8.3'
})

afterEach(async () => {
  inodeOverrides.clear()
  swapAfterRead = null
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('package-contract 64-bit NTFS bigint inode precision', () => {
  it('rejects an unlisted file whose 64-bit inode collides with a listed file in float64', async () => {
    expect(Number(LISTED_INO)).toBe(Number(ADJACENT_INO))
    expect(LISTED_INO).not.toBe(ADJACENT_INO)

    const root = await createStage()
    const listedPath = join(root, 'operator', 'note.txt')
    const plantedPath = join(root, 'unlisted-extra.txt')
    await writeFile(plantedPath, 'not in the inventory')

    inodeOverrides.set(listedPath, LISTED_INO)
    inodeOverrides.set(plantedPath, ADJACENT_INO)

    await expect(readPackageRuntimeContract(contractOptions(root))).resolves.toMatchObject({
      status: 'invalid',
      reason: 'inventory-invalid'
    })
  })

  it('rejects a TOCTOU swap to an adjacent 64-bit inode during bounded file verification', async () => {
    const root = await createStage()
    const listedPath = join(root, 'operator', 'note.txt')

    inodeOverrides.set(listedPath, LISTED_INO)
    swapAfterRead = { path: listedPath, nextIno: ADJACENT_INO, readsSeen: 0 }

    await expect(readPackageRuntimeContract(contractOptions(root))).resolves.toMatchObject({
      status: 'invalid',
      reason: 'inventory-invalid'
    })
  })
})
