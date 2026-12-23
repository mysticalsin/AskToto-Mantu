import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const hold = vi.hoisted(() => ({ on: false, renames: 0 }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    renameSync: (from: string, to: string) => {
      if (hold.on) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
      hold.renames++
      actual.renameSync(from, to)
    }
  }
})
vi.mock('electron')

import {
  flushHeldWrites,
  forgetHeldWrite,
  heldBytes,
  heldNamesIn,
  reportHeldWritesWith,
  saveKeepingNewest
} from './held-writes'

const PLATFORM = process.platform
let dir = ''
let file = ''
let failed: string[] = []
const text = (): string => readFileSync(file, 'utf8')
const save = (value: string): boolean => saveKeepingNewest(file, Buffer.from(value), 0o600)

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'held-writes-'))
  file = join(dir, 'settings.json')
  writeFileSync(file, 'old')
  failed = []
  forgetHeldWrite()
  reportHeldWritesWith((path) => failed.push(path))
  hold.on = true
  hold.renames = 0
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  vi.useFakeTimers()
})
afterEach(() => {
  forgetHeldWrite()
  vi.useRealTimers()
  hold.on = false
  Object.defineProperty(process, 'platform', { value: PLATFORM, configurable: true })
  rmSync(dir, { recursive: true, force: true })
})

describe('a save that Windows refuses while another program holds the file', () => {
  it('keeps the value readable and writes it when the file is free, without telling anyone', async () => {
    expect(save('new')).toBe(false)
    expect(heldBytes(file)?.toString()).toBe('new')
    expect(heldNamesIn(dir)).toEqual(['settings.json'])
    expect(text()).toBe('old')
    hold.on = false
    await vi.advanceTimersByTimeAsync(1_000)
    expect(text()).toBe('new')
    expect(heldBytes(file)).toBeUndefined()
    expect(failed).toEqual([])
  })

  it('writes only the newest of two changes', async () => {
    save('first')
    save('second')
    hold.on = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(text()).toBe('second')
    expect(hold.renames).toBe(1)
  })

  it('lets a later save that succeeds win over the held one', async () => {
    save('first')
    hold.on = false
    expect(save('second')).toBe(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(text()).toBe('second')
  })

  it('does not bring back a file that was removed or replaced meanwhile', async () => {
    save('held')
    rmSync(file)
    hold.on = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(existsSync(file)).toBe(false)
    hold.on = true
    save('held again')
    writeFileSync(file, 'written by another path')
    hold.on = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(text()).toBe('written by another path')
  })

  it('writes nothing that was forgotten, also for a file that never existed', async () => {
    rmSync(file)
    save('key')
    forgetHeldWrite(file)
    hold.on = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(flushHeldWrites()).toEqual([])
    expect(existsSync(file)).toBe(false)
  })

  it('tells the person once, only when the retries are used up, and still saves at quit', async () => {
    save('new')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(failed).toEqual([])
    await vi.advanceTimersByTimeAsync(600_000)
    expect(failed).toEqual([file])
    hold.on = false
    expect(flushHeldWrites()).toEqual([])
    expect(text()).toBe('new')
  })

  it('reports at quit what it still cannot write', () => {
    save('new')
    expect(flushHeldWrites()).toEqual([file])
    expect(failed).toEqual([file])
  })

  it('fails at once for anything that is not a hold', () => {
    hold.on = false
    expect(() => saveKeepingNewest(join(dir, 'missing', 'x'), Buffer.from('a'), 0o600)).toThrow(/ENOENT/)
    expect(heldNamesIn(join(dir, 'missing'))).toEqual([])
  })
})
