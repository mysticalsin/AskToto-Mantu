import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, type PathLike } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { getSettings, setSettings, resetAsrHardwarePreferenceForTests, resetSettingsCacheForTests } from './store'

const fsTrace = vi.hoisted(() => ({
  events: [] as string[],
  fds: new Map<number, string>(),
  failFileFsync: false,
  failDirFsync: false
}))

function errno(code: string): NodeJS.ErrnoException {
  const error = new Error(code) as NodeJS.ErrnoException
  error.code = code
  return error
}

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const openSync = ((path: PathLike, flag: fsOpenFlag, mode?: fsMode) => {
    const fd = actual.openSync(path, flag, mode)
    fsTrace.fds.set(fd, `${String(flag)}:${String(path)}`)
    return fd
  }) as typeof actual.openSync
  return {
    ...actual,
    openSync,
    fsyncSync: (fd: number) => {
      const opened = fsTrace.fds.get(fd) ?? '?'
      fsTrace.events.push(`fsync:${opened}`)
      if (fsTrace.failFileFsync && opened.startsWith('w:')) throw errno('EIO')
      if (fsTrace.failDirFsync && opened.startsWith('r:')) throw errno('EIO')
      return actual.fsyncSync(fd)
    },
    renameSync: (from: PathLike, to: PathLike) => {
      if (String(to).endsWith('settings.json')) fsTrace.events.push('rename')
      return actual.renameSync(from, to)
    }
  }
})

type fsOpenFlag = Parameters<typeof import('node:fs').openSync>[1]
type fsMode = Parameters<typeof import('node:fs').openSync>[2]

vi.mock('electron')

const getAgentConfigurations = vi.fn()
vi.mock('@dust-tt/client', () => {
  class DustAPI {
    getAgentConfigurations(...args: unknown[]): unknown {
      return getAgentConfigurations(...args)
    }
  }
  return { DustAPI }
})

vi.mock('openai', () => {
  class OpenAI {
    chat = { completions: { create: (..._args: unknown[]): unknown => ({}) } }
  }
  return { default: OpenAI }
})

const mockAppGetPath = app.getPath as ReturnType<typeof vi.fn>
const ENCRYPTED_PREFIXES = ['ATKENC1\n', 'ATKENC2\n']

describe('store durable settings replace', () => {
  let userData = ''

  beforeEach(() => {
    fsTrace.events = []
    fsTrace.fds = new Map()
    fsTrace.failFileFsync = false
    fsTrace.failDirFsync = false
    resetAsrHardwarePreferenceForTests()
    resetSettingsCacheForTests()
    userData = mkdtempSync(join(tmpdir(), 'asktoto-store-durable-'))
    const explicit = new Set(['METIS_PROXY_KEY'])
    for (const name of Object.keys(process.env)) {
      if (name.endsWith('_API_KEY') || explicit.has(name)) vi.stubEnv(name, undefined)
    }
    mockAppGetPath.mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })
  })

  afterEach(() => {
    if (userData) rmSync(userData, { recursive: true, force: true })
    vi.unstubAllEnvs()
  })

  it('fsyncs the settings temp file before renaming it into place', () => {
    const settingsFile = join(userData, 'settings.json')

    setSettings({ temperature: 0.2 })

    const renameAt = fsTrace.events.indexOf('rename')
    const fileFsync = fsTrace.events.findIndex(
      (event) => event.startsWith('fsync:w:') && event.endsWith(`${settingsFile}.tmp`)
    )
    expect(fileFsync).toBeGreaterThanOrEqual(0)
    expect(fileFsync).toBeLessThan(renameAt)
    expect(existsSync(`${settingsFile}.tmp`)).toBe(false)
    const bytes = readFileSync(settingsFile)
    expect(ENCRYPTED_PREFIXES).toContain(bytes.subarray(0, 8).toString('utf8'))
    if (process.platform !== 'win32') expect(statSync(settingsFile).mode & 0o777).toBe(0o600)
    if (process.platform !== 'win32') {
      const dirFsync = fsTrace.events.findIndex((event) => event.startsWith('fsync:r:') && event.endsWith(userData))
      expect(dirFsync).toBeGreaterThan(renameAt)
    }
  })

  it('a file fsync failure leaves the previous settings intact and removes the temp file', () => {
    const settingsFile = join(userData, 'settings.json')
    setSettings({ temperature: 0.2 })
    const before = readFileSync(settingsFile)
    fsTrace.events = []
    fsTrace.failFileFsync = true

    expect(() => setSettings({ temperature: 0.9 })).toThrow(/Couldn't save settings/)

    expect(readFileSync(settingsFile)).toEqual(before)
    expect(existsSync(`${settingsFile}.tmp`)).toBe(false)
    expect(fsTrace.events).not.toContain('rename')
    expect(getSettings().temperature).toBe(0.2)
  })

  it.skipIf(process.platform === 'win32')(
    'a directory fsync failure after rename keeps the new settings and drops the cache',
    () => {
      const settingsFile = join(userData, 'settings.json')
      setSettings({ temperature: 0.2 })
      const before = readFileSync(settingsFile)
      fsTrace.events = []
      fsTrace.failDirFsync = true

      expect(() => setSettings({ temperature: 0.4 })).toThrow(/Couldn't save settings/)

      expect(readFileSync(settingsFile)).not.toEqual(before)
      expect(existsSync(`${settingsFile}.tmp`)).toBe(false)
      expect(getSettings().temperature).toBe(0.4)
    }
  )
})
