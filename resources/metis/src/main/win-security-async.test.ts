import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The async probe must never touch the synchronous PowerShell path (it would freeze the Electron main process).
const calls = vi.hoisted(() => ({
  sync: 0,
  syncCalls: [] as Array<{ command: string; args: string[]; options: Record<string, unknown> }>,
  syncReply: null as string | null,
  async: [] as Array<{ command: string; options: Record<string, unknown>; stdin: unknown[] }>,
  reply: null as null | { err?: Error; stdout?: string }
}))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    execFileSync: (command: string, args: string[], options: Record<string, unknown>) => {
      calls.sync++
      calls.syncCalls.push({ command, args, options })
      if (calls.syncReply !== null) return calls.syncReply
      throw new Error('sync probe must not be used')
    },
    execFile: (
      command: string,
      _args: string[],
      options: Record<string, unknown>,
      cb: (err: Error | null, stdout: string) => void
    ) => {
      const record = { command, options, stdin: [] as unknown[] }
      calls.async.push(record)
      setImmediate(() => cb(calls.reply?.err ?? null, calls.reply?.stdout ?? ''))
      return { stdin: { on: () => undefined, end: (b: unknown) => record.stdin.push(b) } }
    }
  }
})
vi.mock('electron')

import {
  isPathAdminOnlyWritableAsync,
  lockPathToCurrentUserWin32,
  readAclForTest,
  readManagedPolicyAuthorityFile,
  WINDOWS_POWERSHELL
} from './win-security'

const REAL_PLATFORM = process.platform
const setPlatform = (p: NodeJS.Platform): void =>
  void Object.defineProperty(process, 'platform', { value: p, configurable: true })
afterEach(() => {
  setPlatform(REAL_PLATFORM)
  calls.sync = 0
  calls.syncCalls = []
  calls.syncReply = null
  calls.async = []
  calls.reply = null
})

const SYSTEM = 'S-1-5-18'
const USERS = 'S-1-5-32-545'
const admin = JSON.stringify({ owner: SYSTEM, aces: [{ sid: SYSTEM, rights: 0x1f01ff, type: 'Allow' }] })
const userWritable = JSON.stringify({
  owner: SYSTEM,
  aces: [
    { sid: SYSTEM, rights: 0x1f01ff, type: 'Allow' },
    { sid: USERS, rights: 0x116, type: 'Allow' }
  ]
})

describe('isPathAdminOnlyWritableAsync', () => {
  it('probes through the async execFile with a bounded timeout, the path on stdin, and never the sync variant', async () => {
    setPlatform('win32')
    calls.reply = { stdout: admin }
    await expect(isPathAdminOnlyWritableAsync('C:\\Tools\\a.exe')).resolves.toBe(true)
    expect(calls.sync).toBe(0)
    expect(calls.async).toHaveLength(1)
    expect(calls.async[0].command).toBe(WINDOWS_POWERSHELL)
    expect(calls.async[0].options.timeout).toBeGreaterThan(0)
    expect(calls.async[0].options.timeout).toBeLessThanOrEqual(8000)
    expect(calls.async[0].stdin).toEqual([Buffer.from('C:\\Tools\\a.exe', 'utf8')])
  })

  it('fails closed: a user-writable ACL, a probe error, a timeout and garbage output are all untrusted', async () => {
    setPlatform('win32')
    calls.reply = { stdout: userWritable }
    await expect(isPathAdminOnlyWritableAsync('C:\\x')).resolves.toBe(false)
    calls.reply = { err: new Error('timed out') }
    await expect(isPathAdminOnlyWritableAsync('C:\\x')).resolves.toBe(false)
    calls.reply = { stdout: 'not json' }
    await expect(isPathAdminOnlyWritableAsync('C:\\x')).resolves.toBe(false)
    expect(calls.sync).toBe(0)
  })

  it('runs file and folder probes concurrently (both start before either finishes)', async () => {
    setPlatform('win32')
    calls.reply = { stdout: admin }
    const both = Promise.all([
      isPathAdminOnlyWritableAsync('C:\\Tools\\a.exe'),
      isPathAdminOnlyWritableAsync('C:\\Tools')
    ])
    expect(calls.async).toHaveLength(2)
    await both
  })

  it('is a no-op off win32', async () => {
    setPlatform('darwin')
    await expect(isPathAdminOnlyWritableAsync('/opt/x')).resolves.toBe(true)
    expect(calls.async).toHaveLength(0)
  })

  it('readManagedPolicyAuthorityFile probes ACLs asynchronously without blocking the main thread', async () => {
    const dir = join(tmpdir(), `wsec-async-policy-${process.pid}`)
    const file = join(dir, 'managed-config.json')
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, '{"requireAuth":true}')
    try {
      setPlatform('win32')
      calls.reply = { stdout: admin }
      const result = await readManagedPolicyAuthorityFile(file, undefined, true)
      expect(result.status).toBe('present')
      expect(calls.sync).toBe(0)
      expect(calls.async).toHaveLength(1)
      expect(calls.async[0].options.windowsHide).toBe(true)
    } finally {
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
    }
  })

  it('passes windowsHide: true on readAcl and lockPathToCurrentUserWin32', () => {
    setPlatform('win32')
    calls.syncReply = admin
    expect(readAclForTest('C:\\ProgramData\\Metis\\managed-config.json')).not.toBeNull()
    expect(calls.syncCalls[0]?.options.windowsHide).toBe(true)

    calls.syncCalls = []
    calls.syncReply = ''
    lockPathToCurrentUserWin32('C:\\Users\\alice\\AppData\\Local\\Temp\\secret.tmp')
    expect(calls.syncCalls).toHaveLength(1)
    expect(calls.syncCalls[0]?.options.windowsHide).toBe(true)
  })
})
