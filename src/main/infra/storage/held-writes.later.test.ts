import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

type Step = 'open' | 'rename'
const disk = vi.hoisted(() => ({
  /** The disk stops before this step until `answer` is called. */
  stopsAt: undefined as string | undefined,
  answer: (): void => undefined,
  fails: undefined as { step: string; code: string } | undefined,
  renamed: 0,
  refused: 0,
  waits: [] as string[]
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const reach = async (step: Step): Promise<void> => {
    if (disk.stopsAt === step) {
      disk.stopsAt = undefined
      await new Promise<void>((resolve) => {
        disk.answer = resolve
      })
    }
    if (disk.fails?.step === step) {
      disk.refused++
      throw Object.assign(new Error(disk.fails.code), { code: disk.fails.code, syscall: step })
    }
  }
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      if (args[1] === 'w') await reach('open')
      return actual.open(...args)
    },
    rename: async (from: string, to: string) => {
      await reach('rename')
      await actual.rename(from, to)
      disk.renamed++
    }
  }
})
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    fsyncSync: (fd: number) => {
      disk.waits.push('fsyncSync')
      actual.fsyncSync(fd)
    },
    renameSync: (from: string, to: string) => {
      disk.waits.push('renameSync')
      actual.renameSync(from, to)
    }
  }
})
vi.mock('electron')

import { defaultFs } from './durable-write'

/** Fresh for each test, as in an app that has just started: a quit cannot be taken back. */
let held: typeof import('./held-writes')
const PLATFORM = process.platform
let dir = ''
let file = ''
const text = (): string => readFileSync(file, 'utf8')
/** Hears what reached the disk, false when another program holds the file, undefined when something else came first. */
const later = (value: string): Promise<string | false | undefined> =>
  held.saveNewestLater(file, Buffer.from(value), 0o600, (onDisk) => onDisk && value)
/** One file can take a hosted Windows PC seconds. */
const soon = (expected: () => void): Promise<void> => vi.waitFor(expected, { timeout: 15_000 })
const stopAt = async (step: Step, value: string): Promise<{ saved: ReturnType<typeof later> }> => {
  disk.stopsAt = step
  const saved = later(value)
  await soon(() => expect(disk.stopsAt).toBeUndefined())
  return { saved }
}

beforeEach(async () => {
  vi.resetModules()
  held = await import('./held-writes')
  dir = mkdtempSync(join(tmpdir(), 'held-later-'))
  file = join(dir, 'settings.json')
  writeFileSync(file, 'old')
  held.reportHeldWritesWith(() => undefined)
  Object.assign(disk, {
    stopsAt: undefined,
    answer: () => undefined,
    fails: undefined,
    renamed: 0,
    refused: 0,
    waits: []
  })
})
afterEach(() => {
  held.forgetHeldWrite()
  Object.defineProperty(process, 'platform', { value: PLATFORM, configurable: true })
  rmSync(dir, { recursive: true, force: true })
})

describe('a save that the app does not wait for', () => {
  it('is read at once while the disk does not answer, and is on disk when it resolves', async () => {
    const { saved } = await stopAt('open', 'new')
    expect(held.heldBytes(file)?.toString()).toBe('new')
    expect(text()).toBe('old')
    disk.answer()
    expect(await saved).toBe('new')
    expect(text()).toBe('new')
    expect(held.heldBytes(file)).toBeUndefined()
    expect(disk.waits).toEqual([])
    expect(readdirSync(dir)).toEqual(['settings.json'])
  })

  it('writes only the newest of the changes made meanwhile, and each caller hears what is on disk', async () => {
    const { saved } = await stopAt('open', 'first')
    const second = later('second')
    const third = later('third')
    expect(held.heldBytes(file)?.toString()).toBe('third')
    disk.answer()
    expect(await Promise.all([saved, second, third])).toEqual(['first', 'third', 'third'])
    expect(text()).toBe('third')
    expect(disk.renamed).toBe(2)
  })

  it.each<Step>([
    'open',
    'rename'
  ])('a quit writes it, and a write that stopped at %s cannot undo that', async (step) => {
    const { saved } = await stopAt(step, 'first')
    const second = later('second')
    expect(held.flushHeldWrites()).toEqual([])
    expect(text()).toBe('second')
    disk.answer()
    expect(await Promise.all([saved, second])).toEqual([undefined, undefined])
    expect(text()).toBe('second')
    expect(readdirSync(dir)).toEqual(['settings.json'])
  })

  it('is on disk at once when it comes after the last write of a quit', async () => {
    held.flushHeldWrites()
    const saved = later('last')
    expect(text()).toBe('last')
    expect(await saved).toBe('last')
  })

  it.each<Step>(['open', 'rename'])('a save that waits wins over a write that stopped at %s', async (step) => {
    const { saved } = await stopAt(step, 'first')
    expect(held.saveKeepingNewest(file, Buffer.from('second'), 0o600)).toBe(true)
    disk.answer()
    await saved
    expect(text()).toBe('second')
    expect(held.heldBytes(file)).toBeUndefined()
  })

  it.each<Step>([
    'open',
    'rename'
  ])('a file that is removed does not come back from a write that stopped at %s', async (step) => {
    const { saved } = await stopAt(step, 'first')
    held.forgetHeldWrite(file)
    rmSync(file)
    disk.answer()
    await saved
    expect(existsSync(file)).toBe(false)
    expect(readdirSync(dir)).toEqual([])
  })

  it('is written after all when the save that took its place fails', async () => {
    const { saved } = await stopAt('open', 'first')
    const refuse = () => {
      throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
    }
    expect(() =>
      held.saveKeepingNewest(file, Buffer.from('second'), 0o600, { ...defaultFs(), openSync: refuse })
    ).toThrow(/ENOSPC/)
    disk.answer()
    expect(await saved).toBe('first')
    expect(text()).toBe('first')
  })

  it('tells its caller when it cannot be written, and the file is read as it is', async () => {
    disk.fails = { step: 'open', code: 'ENOSPC' }
    const first = later('first')
    const second = later('second')
    await expect(first).rejects.toThrow(/ENOSPC/)
    await expect(second).rejects.toThrow(/ENOSPC/)
    expect(held.heldBytes(file)).toBeUndefined()
    expect(text()).toBe('old')
    disk.fails = undefined
    expect(await later('third')).toBe('third')
    expect(text()).toBe('third')
  })

  it('waits out a virus scanner that holds the file for a moment on Windows, and the app does not', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    disk.fails = { step: 'rename', code: 'EPERM' }
    const saved = later('new')
    await soon(() => expect(disk.refused).toBeGreaterThan(1))
    expect(held.heldBytes(file)?.toString()).toBe('new')
    disk.fails = undefined
    expect(await saved).toBe('new')
    expect(text()).toBe('new')
    expect(disk.waits).toEqual([])
  })

  it('is kept and tried again while another program holds the file on Windows', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    disk.fails = { step: 'rename', code: 'EPERM' }
    expect(await later('new')).toBe(false)
    expect(held.heldBytes(file)?.toString()).toBe('new')
    expect(text()).toBe('old')
    await soon(() => expect(text()).toBe('new'))
    expect(held.heldBytes(file)).toBeUndefined()
  })

  it('counts again when a newer change fails while another program holds the file on Windows', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    disk.fails = { step: 'rename', code: 'EPERM' }
    expect(await later('accepted')).toBe(false)
    const { saved } = await stopAt('open', 'newer')
    const newest = later('newest')
    disk.fails = { step: 'open', code: 'ENOSPC' }
    disk.answer()
    await expect(saved).rejects.toThrow(/ENOSPC/)
    await expect(newest).rejects.toThrow(/ENOSPC/)
    expect(held.heldBytes(file)?.toString()).toBe('accepted')
    await soon(() => expect(text()).toBe('accepted'))
    expect(held.heldBytes(file)).toBeUndefined()
  })
})
