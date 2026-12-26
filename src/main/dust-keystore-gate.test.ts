import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const spawnMock = vi.hoisted(() => vi.fn())
const execFileMock = vi.hoisted(() => {
  const fn = vi.fn((...args: unknown[]) => {
    const cb = args.find((arg) => typeof arg === 'function') as ((err: Error) => void) | undefined
    cb?.(Object.assign(new Error('no session'), { status: 44 }))
  })
  // promisify(execFile) uses this symbol and resolves { stdout, stderr }. Without it a success
  // callback's string is not the stdout field readDustSecret destructures. The symbol is inlined
  // because vi.hoisted runs before imports exist.
  const custom = Symbol.for('nodejs.util.promisify.custom')
  Object.assign(fn, {
    [custom](file: string, args: string[], options?: { timeout?: number }) {
      return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
        const done = (err: Error | null, stdout?: string, stderr?: string): void => {
          if (err) reject(err)
          else resolve({ stdout: stdout ?? '', stderr: stderr ?? '' })
        }
        if (options) fn(file, args, options, done)
        else fn(file, args, done)
      })
    }
  })
  return fn
})

vi.mock('node:child_process', () => ({ spawn: spawnMock, execFile: execFileMock }))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/fixture', isPackaged: false, getName: () => 'Metis' },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openPath: vi.fn() }
}))
import { dustDetectSignedIn } from './cli-connect'
import { dustCliSignedIn } from './dust-secret-store'
import {
  localKeystoreExplicitlyForced,
  noteUserDataLocalKeystore,
  resetLocalKeystoreImplicationForTests
} from './secrets'

const ORIGINAL_USERDATA = process.env.ASKTOTO_USERDATA

describe('Dust CLI and the local keystore', () => {
  beforeEach(() => {
    vi.resetModules()
    resetLocalKeystoreImplicationForTests()
    delete process.env.ASKTOTO_LOCAL_KEYSTORE
    spawnMock.mockReset()
    execFileMock.mockReset()
    execFileMock.mockImplementation((...args: unknown[]) => {
      const cb = args.find((arg) => typeof arg === 'function') as ((err: Error) => void) | undefined
      cb?.(Object.assign(new Error('no session'), { status: 44 }))
    })
    spawnMock.mockImplementation(() => {
      const child = new EventEmitter()
      setImmediate(() => child.emit('close', 0))
      return child
    })
  })

  afterEach(() => {
    resetLocalKeystoreImplicationForTests()
    delete process.env.ASKTOTO_LOCAL_KEYSTORE
    if (ORIGINAL_USERDATA === undefined) delete process.env.ASKTOTO_USERDATA
    else process.env.ASKTOTO_USERDATA = ORIGINAL_USERDATA
  })

  it('refuses the sign-in read only when the keystore is explicitly forced', async () => {
    process.env.ASKTOTO_LOCAL_KEYSTORE = '1'
    expect(localKeystoreExplicitlyForced()).toBe(true)
    const reader = vi.fn(async () => true)
    expect(await dustDetectSignedIn(true, reader)).toBe(false)
    expect(reader).not.toHaveBeenCalled()
    expect(await dustCliSignedIn()).toBe(false)
    expect(spawnMock).not.toHaveBeenCalled()
    expect(execFileMock).not.toHaveBeenCalled()
  })

  it('a demo profile path still asks the reader when the launcher left the keystore unset', async () => {
    process.env.ASKTOTO_USERDATA = '/tmp/fixture-profile'
    noteUserDataLocalKeystore()
    expect(process.env.ASKTOTO_LOCAL_KEYSTORE).toBe('1')
    expect(localKeystoreExplicitlyForced()).toBe(false)
    const reader = vi.fn(async () => true)
    expect(await dustDetectSignedIn(localKeystoreExplicitlyForced(), reader)).toBe(true)
    expect(reader).toHaveBeenCalledTimes(1)
    expect(await dustCliSignedIn()).toBe(false)
    expect(spawnMock).not.toHaveBeenCalled()
    expect(execFileMock).toHaveBeenCalled()
  })

  it('is signed in only when both fields are present, and the token never leaves the helper', async () => {
    const commands: string[] = []
    execFileMock.mockImplementation((...args: unknown[]) => {
      commands.push(String(args[0]))
      const cb = args.at(-1) as (err: null, stdout: string, stderr: string) => void
      const argv = Array.isArray(args[1]) ? (args[1] as string[]) : []
      const encIndex = argv.indexOf('-EncodedCommand')
      const account =
        encIndex >= 0 && argv[encIndex + 1]
          ? Buffer.from(argv[encIndex + 1], 'base64').toString('utf16le')
          : JSON.stringify(argv)
      const stdout = account.includes('access_token')
        ? 'synthetic-token'
        : account.includes('workspace_sid')
          ? 'ws-synthetic'
          : ''
      cb(null, stdout, '')
    })
    const signed = await dustCliSignedIn()
    expect(signed).toBe(true)
    expect(typeof signed).toBe('boolean')
    expect(JSON.stringify(commands)).not.toContain('synthetic-token')
    expect(commands.some((command) => /dust(\.cmd)?$/.test(command) || command.includes('status'))).toBe(false)
    expect(execFileMock).toHaveBeenCalledTimes(2)
  })

  it('stays signed out when the token is empty, the workspace is missing, or the read is denied', async () => {
    const deny = Object.assign(new Error('user interaction is not allowed'), { status: 36 })
    execFileMock.mockImplementation((...args: unknown[]) => {
      const cb = args.at(-1) as (err: Error | null, stdout?: string, stderr?: string) => void
      cb(null, '   ', '')
    })
    expect(await dustCliSignedIn()).toBe(false)
    expect(execFileMock).toHaveBeenCalledTimes(1)

    execFileMock.mockClear()
    execFileMock.mockImplementation((...args: unknown[]) => {
      const cb = args.at(-1) as (err: Error | null, stdout?: string, stderr?: string) => void
      const argv = Array.isArray(args[1]) ? (args[1] as string[]) : []
      const encIndex = argv.indexOf('-EncodedCommand')
      const account =
        encIndex >= 0 && argv[encIndex + 1]
          ? Buffer.from(argv[encIndex + 1], 'base64').toString('utf16le')
          : JSON.stringify(argv)
      if (account.includes('access_token')) cb(null, 'synthetic-token', '')
      else cb(Object.assign(new Error('missing'), { status: 44 }))
    })
    expect(await dustCliSignedIn()).toBe(false)

    execFileMock.mockClear()
    execFileMock.mockImplementation((...args: unknown[]) => {
      const cb = args.at(-1) as (err: Error) => void
      cb(deny)
    })
    expect(await dustCliSignedIn()).toBe(false)
    expect(execFileMock).toHaveBeenCalledTimes(1)
  })

  it('reads the Windows store without launching dust', async () => {
    const platform = process.platform
    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      let n = 0
      execFileMock.mockImplementation((...args: unknown[]) => {
        const cb = args.at(-1) as (err: null, stdout: string, stderr: string) => void
        n += 1
        cb(null, n === 1 ? 'synthetic-token' : 'ws-synthetic', '')
      })
      expect(await dustCliSignedIn()).toBe(true)
      const command = String(execFileMock.mock.calls[0]?.[0])
      const argv = (execFileMock.mock.calls[0]?.[1] as string[]).slice(0, 3).join(' ')
      expect(command.toLowerCase()).toContain('powershell')
      expect(command).not.toMatch(/dust(\.cmd)?$/)
      expect(argv).not.toContain('status')
    } finally {
      Object.defineProperty(process, 'platform', { value: platform })
    }
  })
})
