import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type Stats
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The async probe must never touch the synchronous PowerShell path (it would freeze the Electron main process).
const calls = vi.hoisted(() => ({
  sync: 0,
  syncCalls: [] as Array<{ command: string; args: string[]; options: Record<string, unknown> }>,
  syncReply: null as string | null,
  async: [] as Array<{ command: string; options: Record<string, unknown> }>,
  reply: null as null | { err?: Error; stdout?: string },
  // A slow probe: while hold is set, async callbacks wait here until the test releases them.
  hold: false,
  pending: [] as Array<() => void>,
  programs: [] as Array<{
    stdout?: { emit: (event: string, value?: unknown) => boolean }
    emit: (event: string, value?: unknown) => boolean
  }>,
  // Windows could not start the program: it has no output either.
  cannotStart: false,
  warnings: [] as string[],
  // Stands in for a swap-back the file identity cannot see.
  pinnedStat: null as null | { path: string; stats: unknown },
  // Runs while a synchronous probe is "executing", to let time pass during it.
  onSync: null as null | (() => void)
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    lstatSync: (path: string) => (calls.pinnedStat?.path === path ? calls.pinnedStat.stats : actual.lstatSync(path))
  }
})

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const { aclAnswer } = await import('../test-helpers/acl-answer')
  const { fakeProgram } = await import('../test-helpers/fake-program')
  return {
    ...actual,
    execFileSync: (command: string, args: string[], options: Record<string, unknown>) => {
      calls.sync++
      calls.syncCalls.push({ command, args, options })
      calls.onSync?.()
      if (calls.syncReply !== null) return aclAnswer(calls.syncReply, options)
      throw new Error('sync probe must not be used')
    },
    spawn: (command: string, _args: string[], options: Record<string, unknown>) => {
      calls.async.push({ command, options })
      const { child, end } = fakeProgram()
      if (calls.cannotStart) child.stdout = undefined
      calls.programs.push(child)
      const answer = (): void => end(calls.reply?.err ? null : aclAnswer(calls.reply?.stdout ?? '', options))
      if (calls.hold) calls.pending.push(answer)
      else setImmediate(answer)
      return child
    }
  }
})
vi.mock('electron')
vi.mock('./logger', () => ({ mainLog: { warn: (message: string) => calls.warnings.push(message) } }))

import { AdminManagedCache } from './admin-managed-cache'
import {
  askAboutMachinePolicyEarly,
  isAdminManagedTrusted,
  isPathAdminOnlyWritableAsync,
  lockPathToCurrentUserWin32,
  readAclForTest,
  readManagedPolicyAuthorityFile,
  readTrustedAdminManaged,
  resetAclMemoForTests,
  settleAclRefreshForTests,
  WINDOWS_POWERSHELL
} from './win-security'
import { systemToolEnv } from './windows-system-root'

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
  calls.hold = false
  calls.pending = []
  calls.programs = []
  calls.cannotStart = false
  calls.warnings = []
  calls.pinnedStat = null
  calls.onSync = null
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
  it('asks beside the main process with a time limit, without input to wait for, and never the sync variant', async () => {
    setPlatform('win32')
    const limit = vi.spyOn(AbortSignal, 'timeout')
    calls.reply = { stdout: admin }
    await expect(isPathAdminOnlyWritableAsync('C:\\Tools\\a.exe')).resolves.toBe(true)
    expect(calls.sync).toBe(0)
    expect(calls.async).toHaveLength(1)
    expect(calls.async[0].command).toBe(WINDOWS_POWERSHELL)
    expect(limit.mock.calls).toEqual([[8000]])
    expect(calls.async[0].options.signal).toBe(limit.mock.results[0].value)
    expect(calls.async[0].options.stdio).toEqual(['ignore', 'pipe', 'ignore'])
    limit.mockRestore()
  })

  it('gives the question none of the person’s variables, asked either way', async () => {
    setPlatform('win32')
    vi.stubEnv('COMPLUS_Version', 'v0.0.0')
    vi.stubEnv('COR_ENABLE_PROFILING', '1')
    vi.stubEnv('PSModulePath', 'C:\\planted')
    calls.reply = { stdout: admin }
    calls.syncReply = admin
    try {
      expect(readAclForTest('C:\\Tools\\a.exe')).not.toBeNull()
      await expect(isPathAdminOnlyWritableAsync('C:\\Tools\\a.exe')).resolves.toBe(true)
      for (const { options } of [calls.syncCalls[0], calls.async[0]])
        expect(options.env).toEqual({ ...systemToolEnv(), METIS_ACL_PATH: 'C:\\Tools\\a.exe' })
    } finally {
      vi.unstubAllEnvs()
    }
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

  /** Asks, and gives the stand-in PowerShell to the test. */
  function askHeld() {
    setPlatform('win32')
    calls.hold = true
    const answer = isPathAdminOnlyWritableAsync('C:\\Tools\\a.exe')
    return { answer, program: calls.programs[0] }
  }

  it('does not count what a PowerShell printed that then failed', async () => {
    const { answer, program } = askHeld()
    program.stdout?.emit('data', admin)
    program.emit('exit', 1)
    program.emit('close', 1)
    await expect(answer).resolves.toBe(false)
  })

  it('answers at the time limit, also when PowerShell does not end', async () => {
    const { answer, program } = askHeld()
    program.stdout?.emit('data', admin)
    program.emit('error', new Error('The operation was aborted')) // what spawn says at the limit; no end follows
    await expect(answer).resolves.toBe(false)
  })

  it('does not wait for ever when the output of an ended PowerShell stays open', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      const { answer, program } = askHeld()
      program.stdout?.emit('data', admin)
      program.emit('exit', 0)
      await vi.advanceTimersByTimeAsync(8000)
      await expect(answer).resolves.toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('hears the error of a PowerShell that Windows cannot start', async () => {
    calls.cannotStart = true
    const { answer, program } = askHeld()
    // Nobody listening would make this an uncaught error of the app.
    expect(() => program.emit('error', new Error('spawn EMFILE'))).not.toThrow()
    await expect(answer).resolves.toBe(false)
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

describe('an older ACL verdict: served at once, refreshed in the background', () => {
  const base = 1_800_000_000_000
  const REFRESH = 60_000
  const MAX_AGE = 180_000
  let dir = ''
  let file = ''
  const at = (ms: number): void => void vi.setSystemTime(base + ms)
  const release = async (): Promise<void> => {
    calls.pending.splice(0).forEach((answer) => answer())
    await settleAclRefreshForTests()
  }
  const read = (): boolean => isAdminManagedTrusted(file)
  /** Swap a different file into the same path, as a delete-and-replace would. */
  const replaceFile = (): void => {
    writeFileSync(`${file}.next`, '{}')
    renameSync(`${file}.next`, file)
  }
  /** Change attributes only, as a permission edit does: ctime moves, content and mtime stay. */
  const changeAttributes = (): void => {
    const before = statSync(file).ctimeMs
    for (let i = 0; i < 100_000 && statSync(file).ctimeMs === before; i++) chmodSync(file, i % 2 ? 0o600 : 0o400)
    expect(statSync(file).ctimeMs).not.toBe(before)
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'wsec-refresh-'))
    file = join(dir, 'managed-config.json')
    writeFileSync(file, '{}')
    resetAclMemoForTests()
    setPlatform('win32')
    // Only the clock is faked, so promise and setImmediate delivery stay real.
    vi.useFakeTimers({ toFake: ['Date'] })
    at(0)
    calls.syncReply = admin
    expect(read()).toBe(true)
    calls.hold = true
  })
  afterEach(() => {
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  })

  it('starts no probe before the refresh age, then answers at once while one runs', () => {
    at(REFRESH - 1)
    expect(read()).toBe(true)
    expect(calls.async).toHaveLength(0)
    at(REFRESH)
    expect(read()).toBe(true)
    expect(calls.sync).toBe(1)
    expect(calls.async).toHaveLength(1)
  })

  it('keeps one refresh in flight, then allows the next one', async () => {
    at(REFRESH)
    read()
    read()
    at(2 * REFRESH)
    read()
    expect(calls.async).toHaveLength(1)
    calls.reply = { stdout: admin }
    await release()
    expect(read()).toBe(true)
    expect(calls.async).toHaveLength(2)
    expect(calls.sync).toBe(1)
  })

  it('applies an untrusted refresh to the next read', async () => {
    at(REFRESH)
    expect(read()).toBe(true)
    calls.reply = { stdout: userWritable }
    await release()
    expect(read()).toBe(false)
    expect(calls.sync).toBe(1)
  })

  it('keeps a valid policy after a failed refresh: the next read probes synchronously', async () => {
    at(REFRESH)
    read()
    calls.reply = { err: new Error('timed out') }
    await release()
    expect(read()).toBe(true)
    expect(calls.sync).toBe(2)
  })

  // A repeat that held the window for another 8 s bought nothing a longer look off the main thread does not.
  it('pays one synchronous probe in ten minutes of steady reads when the probe always fails', async () => {
    resetAclMemoForTests()
    calls.sync = 0
    calls.hold = false
    calls.syncReply = ''
    calls.reply = { err: new Error('timed out') }
    for (let ms = 0; ms <= 600_000; ms += 6_000) {
      at(ms)
      expect(read()).toBe(false)
      await settleAclRefreshForTests()
    }
    expect(calls.sync).toBe(1)
    // One longer look right after the failure, then one per refresh period.
    expect(calls.async).toHaveLength(11)
  })

  it('after one failed probe the repeat runs off the main thread, and its answer gives trust back', async () => {
    resetAclMemoForTests()
    calls.sync = 0
    calls.syncReply = ''
    const limit = vi.spyOn(AbortSignal, 'timeout')
    expect(read()).toBe(false)
    expect(calls.async).toHaveLength(1)
    expect(limit.mock.calls).toEqual([[20_000]])
    limit.mockRestore()
    at(6_000)
    expect(read()).toBe(false) // no second synchronous probe while that one runs
    calls.reply = { stdout: admin }
    await release()
    expect(read()).toBe(true)
    expect(calls.sync).toBe(1)
  })

  it('says in the log that the policy is not applied yet, and again once it is', async () => {
    resetAclMemoForTests()
    calls.syncReply = ''
    expect(read()).toBe(false)
    expect(calls.warnings).toEqual([expect.stringContaining('not applied yet')])
    calls.reply = { stdout: admin }
    await release()
    expect(calls.warnings).toEqual([expect.stringContaining('not applied yet'), expect.stringContaining('applied now')])
  })

  it('names a user-writable file as the reason when the background answer refuses it', async () => {
    resetAclMemoForTests()
    calls.syncReply = ''
    expect(read()).toBe(false)
    calls.reply = { stdout: userWritable }
    await release()
    expect(read()).toBe(false)
    expect(calls.warnings[1]).toContain('not admin-owned')
  })

  it('gives trust back through the content cache when its 60 s snapshot expires, not a period later', async () => {
    resetAclMemoForTests()
    calls.sync = 0
    calls.syncReply = ''
    const cache = new AdminManagedCache({
      readIdentity: () => {
        const st = statSync(file)
        return { path: file, mtime: st.mtimeMs, dev: st.dev, ino: st.ino }
      },
      readTrusted: () => readTrustedAdminManaged(file)
    })
    expect(cache.read()).toBeNull()
    calls.reply = { stdout: admin }
    await release()
    at(59_999)
    expect(cache.read()).toBeNull()
    at(60_000)
    expect(cache.read()).toBe('{}')
    expect(calls.sync).toBe(1)
  })

  it('counts the age of a synchronous verdict from the start of its probe', () => {
    resetAclMemoForTests()
    calls.onSync = () => at(8_000)
    expect(read()).toBe(true)
    at(REFRESH)
    read()
    expect(calls.async).toHaveLength(1)
  })

  it('counts the age of a background verdict from the start of its probe', async () => {
    at(REFRESH)
    read()
    at(REFRESH + 8_000)
    calls.reply = { stdout: admin }
    await release()
    at(2 * REFRESH)
    read()
    expect(calls.async).toHaveLength(2)
  })

  it('never turns untrusted into trusted from the background: the next read decides', async () => {
    resetAclMemoForTests()
    calls.syncReply = userWritable
    expect(read()).toBe(false)
    at(REFRESH)
    expect(read()).toBe(false)
    calls.reply = { stdout: admin }
    await release()
    const before = calls.sync
    expect(read()).toBe(false)
    expect(calls.sync).toBe(before + 1)
  })

  it('probes a changed file synchronously and drops the older refresh', async () => {
    at(REFRESH)
    read()
    replaceFile()
    calls.syncReply = userWritable
    expect(read()).toBe(false)
    expect(calls.sync).toBe(2)
    calls.reply = { stdout: admin }
    await release()
    expect(read()).toBe(false)
    expect(calls.sync).toBe(2)
  })

  it('probes synchronously at once after a permission change in place', () => {
    changeAttributes()
    calls.syncReply = userWritable
    expect(read()).toBe(false)
    expect(calls.sync).toBe(2)
    expect(calls.async).toHaveLength(0)
  })

  it('drops an answer probed while another file was at the path, even once the original is back', async () => {
    const original: Stats = statSync(file)
    at(REFRESH)
    read()
    renameSync(file, `${file}.aside`)
    writeFileSync(file, '{}')
    calls.reply = { stdout: userWritable } // the other file's ACL
    await release()
    renameSync(`${file}.aside`, file)
    calls.pinnedStat = { path: file, stats: original }
    expect(read()).toBe(true)
    expect(calls.sync).toBe(1)
  })

  it('serves a verdict just under the age limit, and never one that old or older', () => {
    at(MAX_AGE - 1)
    calls.syncReply = userWritable
    expect(read()).toBe(true)
    expect(calls.sync).toBe(1)
    at(MAX_AGE)
    expect(read()).toBe(false)
    expect(calls.sync).toBe(2)
  })

  it('does not let a late refresh overwrite a newer synchronous verdict', async () => {
    at(REFRESH)
    read()
    at(MAX_AGE + REFRESH)
    calls.syncReply = userWritable
    expect(read()).toBe(false)
    calls.reply = { stdout: admin }
    await release()
    expect(read()).toBe(false)
  })

  it('probes synchronously when the clock was set back', () => {
    at(-1)
    calls.syncReply = userWritable
    expect(read()).toBe(false)
    expect(calls.sync).toBe(2)
    expect(calls.async).toHaveLength(0)
  })

  describe('the first question, asked while the app is still loading', () => {
    beforeEach(() => {
      resetAclMemoForTests()
      calls.sync = 0
    })
    /** Asks; the answer comes after `meanwhile`. */
    const ask = async (meanwhile?: () => void): Promise<void> => {
      const asked = askAboutMachinePolicyEarly(file)
      expect(calls.async).toHaveLength(1)
      meanwhile?.()
      calls.pending.splice(0).forEach((answer) => answer())
      await asked
    }

    it.each([
      ['a policy that counts', admin, true],
      ['one that does not', userWritable, false]
    ])('the first reader finds the answer and asks nothing itself: %s', async (_name, stdout, counts) => {
      calls.reply = { stdout }
      await ask()
      expect(read()).toBe(counts)
      expect(calls.sync).toBe(0)
    })

    it('without an answer the policy does not count, until the longer look in the background answers', async () => {
      calls.reply = { err: new Error('timed out') }
      await ask()
      expect(read()).toBe(false)
      calls.reply = { stdout: admin }
      await release()
      expect(read()).toBe(true)
      expect(calls.sync).toBe(0)
    })

    it('an answer given while another file was at the path is thrown away, even once the first one is back', async () => {
      const original: Stats = statSync(file)
      calls.reply = { stdout: admin } // the other file's permissions
      await ask(() => {
        renameSync(file, `${file}.aside`)
        writeFileSync(file, '{}')
      })
      renameSync(`${file}.aside`, file)
      calls.pinnedStat = { path: file, stats: original }
      calls.syncReply = userWritable
      expect(read()).toBe(false)
      expect(calls.sync).toBe(1)
    })

    it('a reader that could not wait keeps its own answer', async () => {
      calls.reply = { stdout: admin }
      calls.syncReply = userWritable
      await ask(() => expect(read()).toBe(false))
      expect(read()).toBe(false)
    })

    it('asks nothing without a file, and nothing on other systems', async () => {
      await askAboutMachinePolicyEarly(join(dir, 'missing.json'))
      setPlatform('linux')
      await askAboutMachinePolicyEarly(file)
      expect(calls.async).toHaveLength(0)
    })
  })

  it('under the 60 s content cache: no synchronous probe for an unchanged file, one after a change', () => {
    // The identity the settings store gives the content cache: it does not include ctime.
    const cache = new AdminManagedCache({
      readIdentity: () => {
        const st = statSync(file)
        return { path: file, mtime: st.mtimeMs, dev: st.dev, ino: st.ino }
      },
      readTrusted: () => readTrustedAdminManaged(file)
    })
    expect(cache.read()).toBe('{}')
    at(61_000)
    expect(cache.read()).toBe('{}')
    expect(calls.sync).toBe(1)
    expect(calls.async).toHaveLength(1)
    changeAttributes()
    calls.syncReply = userWritable
    expect(cache.read()).toBe('{}') // still the content snapshot
    at(122_000)
    expect(cache.read()).toBeNull()
    expect(calls.sync).toBe(2)
  })
})

describe('ACL probe under PowerShell Constrained Language Mode', () => {
  it('fails closed and logs one warning that names the cause', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wsec-clm-'))
    const file = join(dir, 'managed-config.json')
    writeFileSync(file, '{}')
    try {
      resetAclMemoForTests()
      setPlatform('win32')
      calls.syncReply = 'METIS_ACL_CONSTRAINED_LANGUAGE\r\n'
      expect(isAdminManagedTrusted(file)).toBe(false)
      expect(calls.warnings).toHaveLength(1)
      expect(calls.warnings[0]).toContain('Constrained Language Mode')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
