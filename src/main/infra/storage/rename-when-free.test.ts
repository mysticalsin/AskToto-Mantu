/**
 * Windows refuses a rename with EPERM, EACCES or EBUSY while an antivirus or a sync client still holds
 * the file or a file inside the folder. That hold ends within a moment, so the publish step waits for it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const held = vi.hoisted(() => ({ times: 0, code: 'EPERM', calls: 0 }))

function refuseWhileHeld(): void {
  held.calls++
  if (held.times <= 0) return
  held.times--
  throw Object.assign(new Error(held.code), { code: held.code })
}

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    renameSync: (from: string, to: string) => {
      refuseWhileHeld()
      actual.renameSync(from, to)
    }
  }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      refuseWhileHeld()
      await actual.rename(from, to)
    }
  }
})
vi.mock('electron')

import { writeFileDurableSync } from './durable-write'
import { replaceText } from '../../brain/foundation/io'
import { promoteManagedNodeExtract } from '../../managed-node'

const REAL_PLATFORM = process.platform
const setPlatform = (value: NodeJS.Platform): void => {
  Object.defineProperty(process, 'platform', { value, configurable: true })
}

describe('a file briefly held by another program on Windows', () => {
  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rename-held-'))
    setPlatform('win32')
    Object.assign(held, { times: 2, code: 'EPERM', calls: 0 })
  })
  afterEach(() => {
    setPlatform(REAL_PLATFORM)
    held.times = 0
    rmSync(dir, { recursive: true, force: true })
  })

  it('still saves a settings file', () => {
    const file = join(dir, 'settings.json')
    writeFileSync(file, 'old')
    writeFileDurableSync(file, 'new', 0o600)
    expect(readFileSync(file, 'utf8')).toBe('new')
  })

  it('still rewrites a second brain page', async () => {
    const file = join(dir, 'page.md')
    writeFileSync(file, 'old')
    held.code = 'EBUSY'
    await replaceText(file, 'new')
    expect(readFileSync(file, 'utf8')).toBe('new')
  })

  it('still puts an unpacked runtime folder in place, without stopping the main thread', async () => {
    const waits = vi.spyOn(Atomics, 'wait')
    const unpacked = join(dir, 'unpacked')
    mkdirSync(unpacked)
    writeFileSync(join(unpacked, 'node.exe'), 'bin')
    held.code = 'EACCES'
    await promoteManagedNodeExtract(unpacked, join(dir, 'runtime'))
    expect(waits).not.toHaveBeenCalled()
    waits.mockRestore()
    expect(existsSync(join(dir, 'runtime', 'node.exe'))).toBe(true)
  })

  it('gives up on a hold that never ends and keeps the old file', () => {
    const file = join(dir, 'settings.json')
    writeFileSync(file, 'old')
    held.times = 1000
    expect(() => writeFileDurableSync(file, 'new', 0o600)).toThrow(/EPERM/)
    expect(readFileSync(file, 'utf8')).toBe('old')
    expect(held.calls).toBeGreaterThan(1)
    expect(held.calls).toBeLessThan(10)
  })

  it('never stops the main thread for more than 50 ms, however long the hold lasts', () => {
    const waits: number[] = []
    const spy = vi.spyOn(Atomics, 'wait').mockImplementation((_array, _index, _value, ms) => {
      waits.push(ms ?? 0)
      return 'timed-out'
    })
    const file = join(dir, 'settings.json')
    held.times = 1000
    expect(() => writeFileDurableSync(file, 'new', 0o600)).toThrow(/EPERM/)
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(50)
    spy.mockRestore()
  })

  it('does not repeat an error that is not a hold', () => {
    held.code = 'ENOENT'
    expect(() => writeFileDurableSync(join(dir, 'x'), 'new', 0o600)).toThrow(/ENOENT/)
    expect(held.calls).toBe(1)
  })
})
