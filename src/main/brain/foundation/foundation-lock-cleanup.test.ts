import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

interface InjectedRmError {
  match: RegExp
  code: string
}

const injectedRmErrors: InjectedRmError[] = []

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    async rm(path: Parameters<typeof actual.rm>[0], options?: Parameters<typeof actual.rm>[1]) {
      const key = String(path)
      const idx = injectedRmErrors.findIndex((entry) => entry.match.test(key))
      if (idx >= 0) {
        const [hit] = injectedRmErrors.splice(idx, 1)
        throw Object.assign(new Error(`${hit.code}: simulated Windows handle hold on ${key}`), {
          code: hit.code
        })
      }
      return actual.rm(path, options)
    }
  }
})

import { claimRootLock, releaseRootLock, setLockReclaimHook } from './io'

const roots: string[] = []

afterEach(async () => {
  injectedRmErrors.length = 0
  setLockReclaimHook(null)
  while (roots.length) {
    const path = roots.pop()
    if (path) {
      await releaseRootLock(path).catch(() => undefined)
      await rm(path, { recursive: true, force: true })
    }
  }
})

async function freshRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'brain-lock-cleanup-'))
  roots.push(root)
  return root
}

async function plantDeadLock(root: string): Promise<number> {
  const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' })
  const pid = child.pid ?? 0
  await new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve()
      return
    }
    child.once('exit', () => resolve())
  })
  expect(pid).toBeGreaterThan(0)
  const deadline = Date.now() + 2_000
  let alive = true
  while (alive && Date.now() < deadline) {
    try {
      process.kill(pid, 0)
      await new Promise((resolve) => setTimeout(resolve, 10))
    } catch {
      alive = false
    }
  }
  expect(alive).toBe(false)
  const dir = join(root, '.metis', 'root.lock')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'pid'), `${pid}\n`)
  return pid
}

function stagingNames(names: string[]): string[] {
  return names.filter((name) => name.startsWith('.root-lock-') || name.startsWith('.lock-retired-'))
}

describe('brain root lock Windows transient rm retries', () => {
  it('cleans up retired lock directories across transient EBUSY and EACCES errors', async () => {
    const root = await freshRoot()
    await plantDeadLock(root)
    injectedRmErrors.push({ match: /\.root-lock-prev-/, code: 'EBUSY' }, { match: /\.root-lock-prev-/, code: 'EACCES' })

    expect(await claimRootLock(root)).toBe(true)
    expect(injectedRmErrors).toEqual([])
    const names = await readdir(join(root, '.metis'))
    expect(stagingNames(names)).toEqual([])
  })

  it('removes the lock directory on release across transient ENOTEMPTY and EACCES errors', async () => {
    const root = await freshRoot()
    expect(await claimRootLock(root)).toBe(true)
    injectedRmErrors.push({ match: /root\.lock$/, code: 'ENOTEMPTY' }, { match: /root\.lock$/, code: 'EACCES' })

    await releaseRootLock(root)
    expect(injectedRmErrors).toEqual([])
    const names = await readdir(join(root, '.metis'))
    expect(names).not.toContain('root.lock')
  })

  it('leaves no staged or retired lock dirs behind when concurrent claims hit transient EPERM and EBUSY', async () => {
    const root = await freshRoot()
    await plantDeadLock(root)
    let entered = 0
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    setLockReclaimHook(async () => {
      entered += 1
      await gate
    })
    injectedRmErrors.push({ match: /\.root-lock-next-/, code: 'EPERM' }, { match: /\.root-lock-prev-/, code: 'EBUSY' })

    const first = claimRootLock(root)
    const second = claimRootLock(root)
    try {
      const started = Date.now()
      while (entered < 2 && Date.now() - started < 5_000) {
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      expect(entered).toBe(2)
      release()
      const outcome = await Promise.all([first, second])
      expect(outcome.filter(Boolean)).toHaveLength(1)
      expect(await readFile(join(root, '.metis', 'root.lock', 'pid'), 'utf8')).toBe(`${process.pid}\n`)
      expect(injectedRmErrors).toEqual([])
      const names = await readdir(join(root, '.metis'))
      expect(stagingNames(names)).toEqual([])
    } finally {
      release()
      await Promise.allSettled([first, second])
    }
  })
})
