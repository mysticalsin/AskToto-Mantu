import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { claimRootLock, releaseRootLock, setLockReclaimHook } from './io'

const roots: string[] = []

afterEach(async () => {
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
  const root = await mkdtemp(join(tmpdir(), 'brain-lock-'))
  roots.push(root)
  return root
}

function killed(child: ReturnType<typeof spawn>): Promise<void> {
  return new Promise((resolve) => {
    child.once('exit', () => resolve())
    child.kill('SIGKILL')
  })
}

async function plantDeadLock(root: string): Promise<number> {
  const child = spawn('sleep', ['30'], { stdio: 'ignore' })
  const pid = child.pid ?? 0
  await killed(child)
  expect(pid).toBeGreaterThan(0)
  let alive = true
  try {
    process.kill(pid, 0)
  } catch {
    alive = false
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

describe('brain root lock reclaim', () => {
  it('lets only the first claim keep a lock both saw as dead', async () => {
    const root = await freshRoot()
    const dead = await plantDeadLock(root)
    const dir = join(root, '.metis', 'root.lock')
    let releaseA: () => void = () => undefined
    let releaseB: () => void = () => undefined
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve
    })
    const gateB = new Promise<void>((resolve) => {
      releaseB = resolve
    })
    let entered = 0
    setLockReclaimHook(async () => {
      entered += 1
      if (entered === 1) await gateA
      else {
        releaseA()
        await gateB
      }
    })
    const first = claimRootLock(root).then((ok) => {
      releaseB()
      return ok
    })
    let second: Promise<boolean> | null = null
    try {
      const started = Date.now()
      while (entered < 1 && Date.now() - started < 2_000) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      expect(entered).toBe(1)
      second = claimRootLock(root)
      const [a, b] = await Promise.all([first, second])
      expect([a, b].filter(Boolean)).toHaveLength(1)
      expect(a).toBe(true)
      expect(b).toBe(false)
      expect(await readFile(join(dir, 'pid'), 'utf8')).toBe(`${process.pid}\n`)
      expect(await readFile(join(dir, 'pid'), 'utf8')).not.toBe(`${dead}\n`)
      const names = await readdir(join(root, '.metis'))
      expect(stagingNames(names)).toEqual([])
    } finally {
      releaseA()
      releaseB()
      await Promise.allSettled(second ? [first, second] : [first])
    }
  })

  it('guard: a live pid is left in place and the reclaim hook does not run', async () => {
    const root = await freshRoot()
    const child = spawn('sleep', ['30'], { stdio: 'ignore' })
    const pid = child.pid ?? 0
    try {
      expect(pid).toBeGreaterThan(0)
      const dir = join(root, '.metis', 'root.lock')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'pid'), `${pid}\n`)
      let entered = 0
      setLockReclaimHook(async () => {
        entered += 1
      })
      expect(await claimRootLock(root)).toBe(false)
      expect(entered).toBe(0)
      expect(await readFile(join(dir, 'pid'), 'utf8')).toBe(`${pid}\n`)
    } finally {
      await killed(child)
    }
  })

  it('takes a silent lock of a live pid only once it has stayed silent: a holder that slept beats first', async () => {
    const root = await freshRoot()
    const child = spawn('sleep', ['30'], { stdio: 'ignore' })
    try {
      const dir = join(root, '.metis', 'root.lock')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'pid'), `${child.pid}\n`)
      const old = new Date(Date.now() - 60 * 60_000)
      await utimes(join(dir, 'pid'), old, old)
      vi.useFakeTimers({ toFake: ['Date'] })
      expect(await claimRootLock(root)).toBe(false)
      expect(await claimRootLock(root)).toBe(false)
      vi.setSystemTime(Date.now() + 90_000)
      expect(await claimRootLock(root)).toBe(true)
    } finally {
      vi.useRealTimers()
      await killed(child)
    }
  })

  it('keeps one winner when two claims pass the dead pid before either renames', async () => {
    const waitUntil = async (count: number, entered: () => number): Promise<void> => {
      const started = Date.now()
      while (entered() < count && Date.now() - started < 5_000) {
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
    }
    for (let round = 0; round < 12; round += 1) {
      const root = await freshRoot()
      const dead = await plantDeadLock(root)
      const dir = join(root, '.metis', 'root.lock')
      let entered = 0
      let release = (): void => undefined
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      setLockReclaimHook(async () => {
        entered += 1
        await gate
      })
      const first = claimRootLock(root)
      let second: Promise<boolean> | null = null
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await waitUntil(1, () => entered)
        expect(entered, `round ${round} reached the dead-pid hook`).toBe(1)
        second = claimRootLock(root)
        await waitUntil(2, () => entered)
        expect(entered, `round ${round} both waited before the rename`).toBe(2)
        expect(await readFile(join(dir, 'pid'), 'utf8'), `round ${round} still the dead pid`).toBe(`${dead}\n`)
        const parked = await readdir(join(root, '.metis'))
        expect(
          parked.filter((name) => name.startsWith('.lock-retired-')),
          `round ${round} not renamed`
        ).toEqual([])
        release()
        const outcome = await Promise.race([
          Promise.all([first, second]),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`round ${round} stuck after release (${entered})`)), 8_000)
          })
        ])
        clearTimeout(timer)
        const winners = outcome.filter(Boolean)
        expect(winners, `round ${round} winners`).toHaveLength(1)
        expect(await readFile(join(dir, 'pid'), 'utf8'), `round ${round} pid`).toBe(`${process.pid}\n`)
        const names = await readdir(join(root, '.metis'))
        expect(stagingNames(names), `round ${round} retired`).toEqual([])
      } finally {
        clearTimeout(timer)
        release()
        await Promise.allSettled(second ? [first, second] : [first])
        setLockReclaimHook(null)
        await releaseRootLock(root)
      }
    }
  })
})
