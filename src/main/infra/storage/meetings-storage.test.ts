import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { lookup } from 'node:dns/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'

vi.mock('../../logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn() }, auditLog: vi.fn() }))
vi.mock('../../mac-helper', () => ({ macStatFlagsSpawnSpec: vi.fn(() => null) }))

import { createFifo, releaseFifo } from '../../../../scripts/qa/fixtures/fifo.mjs'
import { createStorageGateway, threadpoolSize, type FileClass, type StorageFs, type StorageGateway } from './gateway'
import { classifyAll, storageAt, useStorageForTests } from './meetings-storage'

describe.skipIf(process.platform === 'win32')('storageAt shares one admission across roots', () => {
  const pool = threadpoolSize(process.env.UV_THREADPOOL_SIZE)
  const perRoot = Math.max(1, pool - 2)
  let rootA: string
  let rootB: string
  let fifos: string[]

  beforeEach(() => {
    useStorageForTests()
    rootA = mkdtempSync(join(tmpdir(), 'meetings-storage-a-'))
    rootB = mkdtempSync(join(tmpdir(), 'meetings-storage-b-'))
    fifos = []
  })

  afterEach(() => {
    for (const fifo of fifos) releaseFifo(fifo)
    rmSync(rootA, { recursive: true, force: true })
    rmSync(rootB, { recursive: true, force: true })
  })

  it('blocked reads under three root spellings leave the async write, dns.lookup and two pool threads free', async () => {
    const roots = [
      { root: rootA, dir: rootA, prefix: 'a' },
      { root: rootB, dir: rootB, prefix: 'b' },
      { root: rootA + sep, dir: rootA, prefix: 'c' }
    ]
    const reads: Promise<unknown>[] = []
    for (const { root, dir, prefix } of roots) {
      for (let i = 0; i < perRoot; i += 1) {
        const name = `2026-01-01_090000-${prefix}-${i}.md`
        const fifo = join(dir, name)
        createFifo(fifo)
        fifos.push(fifo)
        reads.push(storageAt(root).read(name))
      }
    }
    const settled = Promise.all(reads)
    await new Promise((resolve) => setTimeout(resolve, 100))

    const writeDir = mkdtempSync(join(tmpdir(), 'meetings-storage-write-'))
    try {
      // The reads stay blocked until released below, so a starved pool never finishes these. The deadline only
      // tells starvation from a slow runner.
      const stillFree = async (work: Promise<unknown>): Promise<void> => {
        let timer: NodeJS.Timeout | undefined
        const starved = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('the thread pool is starved')), 8_000)
        })
        await Promise.race([work, starved]).finally(() => clearTimeout(timer))
      }
      await stillFree(writeFile(join(writeDir, 'probe.txt'), 'x'))
      await stillFree(lookup('localhost'))
    } finally {
      rmSync(writeDir, { recursive: true, force: true })
    }

    // One synchronous pass: a woken read opens its next file only on a later turn of the event loop.
    const opened = fifos.filter((fifo) => releaseFifo(fifo)).length
    expect(opened).toBeGreaterThan(0)
    expect(opened).toBeLessThanOrEqual(perRoot)

    let done = false
    void settled.finally(() => {
      done = true
    })
    while (!done) {
      for (const fifo of fifos) releaseFifo(fifo)
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }, 20_000)
})

describe('storageAt keys gateways by resolved root', () => {
  let rootA: string
  let rootB: string

  beforeEach(() => {
    useStorageForTests()
    rootA = mkdtempSync(join(tmpdir(), 'meetings-storage-a-'))
    rootB = mkdtempSync(join(tmpdir(), 'meetings-storage-b-'))
  })

  afterEach(() => {
    rmSync(rootA, { recursive: true, force: true })
    rmSync(rootB, { recursive: true, force: true })
  })

  it('two spellings of one folder get the same gateway', () => {
    expect(storageAt(rootA + sep)).toBe(storageAt(rootA))
    expect(storageAt(rootB)).not.toBe(storageAt(rootA))
  })
})

describe('classifyAll asks again about files that got no answer', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  const version = { mtimeMs: 1, ctimeMs: 1, size: 1 }
  const ok: FileClass = { status: 'ok', version, isSymlink: false, isRegular: true }
  const unknown: FileClass = { ...ok, status: 'unknown' }
  const degraded: FileClass = { status: 'degraded' }

  /** A gateway that gives the next of `rounds` to each classify, and the last one from then on. */
  function answering(...rounds: Array<Record<string, FileClass>>) {
    const asked: string[][] = []
    const gateway = {
      async classify(paths: readonly string[]) {
        const round = rounds[Math.min(asked.push([...paths]), rounds.length) - 1]!
        return new Map(paths.map((path): [string, FileClass] => [path, round[path]!]))
      }
    } as unknown as StorageGateway
    return { gateway, asked }
  }

  it('goes on with fewer files while that brings answers, and stops when the disk gives none', async () => {
    const { gateway, asked } = answering({ a: ok, b: degraded, c: degraded }, { b: ok, c: degraded }, { c: degraded })

    const classes = await classifyAll(gateway, ['a', 'b', 'c'])

    expect(asked).toEqual([['a', 'b', 'c'], ['b'], ['c']])
    expect(classes.get('b')).toEqual(ok)
    expect(classes.get('c')).toEqual(degraded)
  })

  it('does not ask again once the caller has aborted', async () => {
    const { gateway, asked } = answering({ a: unknown, b: { status: 'aborted' } })

    await classifyAll(gateway, ['a', 'b'])

    expect(asked).toHaveLength(1)
  })

  it('does not ask a folder again that answered for no file', async () => {
    const { gateway, asked } = answering({ a: { status: 'timeout' }, b: degraded })

    await classifyAll(gateway, ['a', 'b'])

    expect(asked).toHaveLength(1)
  })

  it('asks every batch once more, also the late ones, when the cloud check outlasts a deadline', async () => {
    vi.useFakeTimers()
    const seen = new Set<string>()
    const gateway = {
      // The first ask about a batch ends at its deadline; by the second one the check has its answer.
      async classify(paths: readonly string[]) {
        const again = seen.has(paths[0]!)
        for (const path of paths) seen.add(path)
        await new Promise((resolve) => setTimeout(resolve, again ? 400 : 2_000))
        return new Map(paths.map((path): [string, FileClass] => [path, again ? ok : unknown]))
      }
    } as unknown as StorageGateway

    const pending = classifyAll(
      gateway,
      Array.from({ length: 8_000 }, (_, i) => `f${i}.md`)
    )
    await vi.advanceTimersByTimeAsync(60_000)

    expect([...(await pending).values()].every((fileClass) => fileClass.status === 'ok')).toBe(true)
  })

  it('halves an ask that left the cloud check no time, until it answers', async () => {
    const asked: number[] = []
    const gateway = {
      async classify(paths: readonly string[]) {
        asked.push(paths.length)
        const inTime = paths.length <= 5
        return new Map(paths.map((path, i): [string, FileClass] => [path, inTime ? ok : i < 40 ? unknown : degraded]))
      }
    } as unknown as StorageGateway

    const classes = await classifyAll(
      gateway,
      Array.from({ length: 100 }, (_, i) => `f${i}.md`)
    )

    expect(asked.slice(0, 5)).toEqual([100, 20, 10, 5, 5])
    expect([...classes.values()].every((fileClass) => fileClass.status === 'ok')).toBe(true)
  })

  /** Classes `count` files on a disk where every call takes `ms`, on a fake clock. */
  async function onSlowDisk(count: number, ms: number): Promise<{ statuses: string[]; tookMs: number }> {
    vi.useFakeTimers()
    const names = Array.from({ length: count }, (_, i) => `f${i}.md`)
    const slowly = <T>(value: T): Promise<T> => new Promise((resolve) => setTimeout(() => resolve(value), ms))
    const fs: StorageFs = {
      readdir: () => slowly(names),
      readFile: () => slowly(Buffer.alloc(0)),
      realpath: (path) => slowly(path),
      stat: () => slowly(version),
      lstat: () => slowly({ isSymbolicLink: false })
    }
    const gateway = createStorageGateway({
      root: () => tmpdir(),
      detector: { classify: async (files) => new Map(files.map((file) => [file.path, 'local' as const])) },
      fs,
      poolSize: 4
    })

    const startedAt = performance.now()
    let tookMs = -1
    const pending = classifyAll(gateway, names).finally(() => (tookMs = performance.now() - startedAt))
    await vi.advanceTimersByTimeAsync(120_000)
    return { statuses: [...(await pending).values()].map((fileClass) => fileClass.status), tookMs }
  }

  it('gets through a disk too slow for one deadline', async () => {
    const { statuses } = await onSlowDisk(500, 15)

    // The calls running as a deadline passes end 'timeout', one per permit; those are not asked twice.
    expect(statuses.filter((status) => status !== 'ok' && status !== 'timeout')).toEqual([])
    expect(statuses.filter((status) => status === 'timeout').length).toBeLessThanOrEqual(2)
  })

  it.each([
    [50, 150],
    [100, 80]
  ])('at %i ms a call answers in bounded time, with the first files classed', async (ms, atLeast) => {
    const { statuses, tookMs } = await onSlowDisk(1_000, ms)

    expect(tookMs).toBeLessThanOrEqual(15_000)
    expect(statuses.filter((status) => status === 'ok').length).toBeGreaterThanOrEqual(atLeast)
    expect(statuses.slice(0, atLeast).filter((status) => status !== 'ok' && status !== 'timeout')).toEqual([])
  })
})

describe('classifyAll over three readers at once', () => {
  beforeEach(() => {
    useStorageForTests({
      poolSize: 4,
      fs: {
        readdir: async () => [],
        readFile: async () => Buffer.alloc(0),
        realpath: async (path) => path,
        stat: async () => ({ mtimeMs: 1, ctimeMs: 1, size: 1 }),
        lstat: async () => ({ isSymbolicLink: false })
      }
    })
  })

  it('answers every one of 2,000 files ok in all three', async () => {
    const names = Array.from({ length: 2_000 }, (_, i) => `f${i}.md`)
    const gateway = storageAt(tmpdir())

    const passes = await Promise.all([1, 2, 3].map(() => classifyAll(gateway, names)))

    for (const pass of passes) {
      expect(pass.size).toBe(2_000)
      expect([...pass.values()].filter((fileClass) => fileClass.status !== 'ok')).toEqual([])
    }
  })
})
