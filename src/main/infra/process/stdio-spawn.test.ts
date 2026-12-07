import { afterEach, describe, expect, it, vi } from 'vitest'

const spawnMock = vi.hoisted(() => vi.fn(() => ({})))
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: spawnMock
}))

import { spawnStdio } from './stdio-spawn'

const REAL_PLATFORM = process.platform
const setPlatform = (p: NodeJS.Platform): void =>
  void Object.defineProperty(process, 'platform', { value: p, configurable: true })
afterEach(() => {
  setPlatform(REAL_PLATFORM)
  spawnMock.mockClear()
})

const optionsOf = (): Record<string, unknown> =>
  (spawnMock.mock.calls[0] as unknown as [string, string[], Record<string, unknown>])[2]

describe('spawnStdio', () => {
  it('never derives windowsVerbatimArguments from a cmd.exe basename', () => {
    setPlatform('win32')
    spawnStdio('C:\\Windows\\System32\\cmd.exe', ['/c', 'x'], { env: {} })
    expect(optionsOf().windowsVerbatimArguments).toBe(false)
  })

  it('honours the flag only on win32 and only when cmdShimSpawn set it', () => {
    setPlatform('win32')
    spawnStdio('C:\\Windows\\System32\\cmd.exe', [], { env: {}, windowsVerbatimArguments: true })
    expect(optionsOf().windowsVerbatimArguments).toBe(true)
    spawnMock.mockClear()
    setPlatform('darwin')
    spawnStdio('/bin/sh', [], { env: {}, windowsVerbatimArguments: true })
    expect(optionsOf().windowsVerbatimArguments).toBe(false)
  })

  it('always spawns without a shell, in a process group on posix', () => {
    setPlatform('darwin')
    spawnStdio('/opt/x', ['a'], { env: {}, shell: true })
    expect(optionsOf()).toMatchObject({ shell: false, detached: true })
  })

  it('always sets windowsHide: true even if the caller omits or disables it', () => {
    setPlatform('win32')
    spawnStdio('C:\\Tools\\server.exe', [], { env: {} })
    expect(optionsOf().windowsHide).toBe(true)
    spawnMock.mockClear()
    spawnStdio('C:\\Tools\\server.exe', [], { env: {}, windowsHide: false })
    expect(optionsOf().windowsHide).toBe(true)
  })
})
