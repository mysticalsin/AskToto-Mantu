import { chmodSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync, type Stats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The look the running app takes at the machine policy: the rules of readMachinePolicy, without holding main.
const probe = vi.hoisted(() => ({
  sync: 0,
  async: 0,
  syncReply: '',
  /** null: PowerShell gives no answer. */
  reply: null as string | null,
  hold: false,
  pending: [] as Array<() => void>
}))
const disk = vi.hoisted(() => ({
  handles: [] as FileHandle[],
  /** The test cannot make a root-owned file, so the held file is reported as one. */
  asRoot: false,
  /** Another program holds the file shut. */
  locked: false,
  afterRead: null as null | (() => void)
}))
const warnings = vi.hoisted((): string[] => [])

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const { aclAnswer } = await import('../test-helpers/acl-answer')
  const { fakeProgram } = await import('../test-helpers/fake-program')
  return {
    ...actual,
    execFileSync: (_command: string, _args: string[], options: unknown) => {
      probe.sync++
      return aclAnswer(probe.syncReply, options)
    },
    spawn: (_command: string, _args: string[], options: unknown) => {
      probe.async++
      const { child, end } = fakeProgram()
      const answer = (): void => end(probe.reply && aclAnswer(probe.reply, options))
      if (probe.hold) probe.pending.push(answer)
      else setImmediate(answer)
      return child
    }
  }
})
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    fstatSync: (fd: number) => {
      const st = actual.fstatSync(fd)
      if (disk.asRoot) st.uid = 0
      return st
    }
  }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      if (disk.locked) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
      const handle = await actual.open(...args)
      disk.handles.push(handle)
      const heldStat = handle.stat.bind(handle)
      handle.stat = (async () => {
        const st: Stats = await heldStat()
        if (disk.asRoot) st.uid = 0
        return st
      }) as FileHandle['stat']
      const heldRead = handle.readFile.bind(handle)
      handle.readFile = (async () => {
        const bytes = await heldRead()
        disk.afterRead?.()
        return bytes
      }) as FileHandle['readFile']
      return handle
    }
  }
})
vi.mock('./logger', () => ({ mainLog: { warn: (message: string) => warnings.push(message) } }))

import { sha256Of } from '../test-helpers/acl-answer'
import {
  askAboutMachinePolicyEarly,
  lookAtMachinePolicy,
  readMachinePolicy,
  readTrustedAdminManagedBytes,
  resetAclMemoForTests
} from './win-security'

const REAL_PLATFORM = process.platform
const setPlatform = (p: NodeJS.Platform): void =>
  void Object.defineProperty(process, 'platform', { value: p, configurable: true })

const SYSTEM = 'S-1-5-18'
const USERS = 'S-1-5-32-545'
const systemAce = { sid: SYSTEM, rights: 0x1f01ff, type: 'Allow' }
const admin = JSON.stringify({ owner: SYSTEM, aces: [systemAce] })
const userWritable = JSON.stringify({
  owner: SYSTEM,
  aces: [systemAce, { sid: USERS, rights: 0x116, type: 'Allow' }]
})

const POLICY = '{"requireAuth":true}'
const BASE = 1_800_000_000_000
let dir = ''
let file = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wsec-look-'))
  file = join(dir, 'managed-config.json')
  writeFileSync(file, POLICY)
  resetAclMemoForTests()
  Object.assign(probe, { sync: 0, async: 0, syncReply: admin, reply: admin, hold: false, pending: [] })
  Object.assign(disk, { handles: [], asRoot: false, locked: false, afterRead: null })
  warnings.length = 0
  // Only the clock is faked, so promise and setImmediate delivery stay real.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(BASE)
})
afterEach(() => {
  setPlatform(REAL_PLATFORM)
  vi.useRealTimers()
  // Every file a look opened is closed again, whatever the look said.
  expect(disk.handles.filter((handle) => handle.fd !== -1)).toEqual([])
  rmSync(dir, { recursive: true, force: true })
})

describe('lookAtMachinePolicy on Windows', () => {
  beforeEach(() => setPlatform('win32'))

  it('gives what readMachinePolicy gives, with the permissions asked in the background', async () => {
    const looked = await lookAtMachinePolicy(file)
    expect(probe).toMatchObject({ sync: 0, async: 1 })
    resetAclMemoForTests()
    expect(looked).toEqual(readMachinePolicy(file))
    expect(looked).toEqual({ text: POLICY, state: 'present' })
  })

  it('says absent for no file, without a PowerShell start', async () => {
    await expect(lookAtMachinePolicy(join(dir, 'none.json'))).resolves.toEqual({ text: null, state: 'absent' })
    expect(probe).toMatchObject({ sync: 0, async: 0 })
  })

  it('gives no text for a file a user can write', async () => {
    probe.reply = userWritable
    await expect(lookAtMachinePolicy(file)).resolves.toEqual({ text: null, state: 'present' })
  })

  it('refuses a new policy while its permissions cannot be read, and asks again only a minute later', async () => {
    await lookAtMachinePolicy(file)
    // IT replaces the policy, and the question about the new file stays without an answer. The old text must not go on.
    renameSync(file, `${file}.aside`)
    writeFileSync(file, '{"requireAuth":true,"provider":"x"}')
    probe.reply = null
    const refused = { text: null, state: 'present' }
    await expect(lookAtMachinePolicy(file)).resolves.toEqual(refused)
    expect(warnings).toEqual([expect.stringContaining('company policy is not applied yet')])
    vi.setSystemTime(BASE + 59_999)
    probe.reply = admin
    await expect(lookAtMachinePolicy(file)).resolves.toEqual(refused)
    expect(probe.async).toBe(2)
    vi.setSystemTime(BASE + 60_000)
    await expect(lookAtMachinePolicy(file)).resolves.toMatchObject({ text: expect.stringContaining('provider') })
    expect(probe).toMatchObject({ sync: 0, async: 3 })
    expect(warnings).toHaveLength(2)
    expect(warnings[1]).toContain('company policy is applied now')
  })

  it('names AppLocker or WDAC as the cause, also for a policy that is replaced', async () => {
    probe.reply = 'METIS_ACL_CONSTRAINED_LANGUAGE\r\n'
    const refused = { text: null, state: 'present' }
    await expect(lookAtMachinePolicy(file)).resolves.toEqual(refused)
    expect(warnings).toEqual([expect.stringContaining('Constrained Language Mode')])
    renameSync(file, `${file}.aside`)
    writeFileSync(file, '{"requireAuth":true,"provider":"x"}')
    await expect(lookAtMachinePolicy(file)).resolves.toEqual(refused)
    expect(warnings).toHaveLength(2)
    expect(warnings[1]).toContain('Constrained Language Mode')
  })

  it('keeps the verdict about the same file while the permissions cannot be read again', async () => {
    await lookAtMachinePolicy(file)
    probe.reply = null
    vi.setSystemTime(BASE + 60_000)
    await expect(lookAtMachinePolicy(file)).resolves.toEqual({ text: POLICY, state: 'present' })
    vi.setSystemTime(BASE + 119_999)
    await expect(lookAtMachinePolicy(file)).resolves.toEqual({ text: POLICY, state: 'present' })
    expect(probe.async).toBe(2)
    expect(warnings).toEqual([])
  })

  it('has no answer for a file that is locked for a moment, and refuses it when that lasts', async () => {
    let time = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => time)
    disk.locked = true
    try {
      await expect(lookAtMachinePolicy(file)).rejects.toThrow('EBUSY')
      time = 4_999
      await expect(lookAtMachinePolicy(file)).rejects.toThrow('EBUSY')
      time = 5_000
      await expect(lookAtMachinePolicy(file)).resolves.toEqual({ text: null, state: 'unknown' })
      disk.locked = false
      await expect(lookAtMachinePolicy(file)).resolves.toEqual({ text: POLICY, state: 'present' })
      disk.locked = true
      await expect(lookAtMachinePolicy(file)).rejects.toThrow('EBUSY')
    } finally {
      clock.mockRestore()
    }
  })

  it('asks for a permission verdict again once it is a minute old', async () => {
    await lookAtMachinePolicy(file)
    probe.reply = userWritable
    vi.setSystemTime(BASE + 59_999)
    await expect(lookAtMachinePolicy(file)).resolves.toEqual({ text: POLICY, state: 'present' })
    expect(probe.async).toBe(1)
    vi.setSystemTime(BASE + 60_000)
    await expect(lookAtMachinePolicy(file)).resolves.toEqual({ text: null, state: 'present' })
    expect(probe).toMatchObject({ sync: 0, async: 2 })
  })

  it('has no answer when another file took the path while the permissions were asked', async () => {
    probe.hold = true
    const look = lookAtMachinePolicy(file)
    const refused = expect(look).rejects.toThrow('changed while it was read')
    await vi.waitFor(() => expect(probe.pending).toHaveLength(1), { timeout: 15_000 })
    renameSync(file, `${file}.aside`)
    writeFileSync(file, '{}')
    probe.pending.splice(0).forEach((answer) => answer())
    await refused
  })

  it.each([
    ['is about other content', { sha256: sha256Of('{"requireAuth":false}') }],
    ['names no content, as for a file of more than 1 MB', { sha256: '' }]
  ])('an administrator-only answer that %s counts for nothing, however the policy is read', async (_name, content) => {
    probe.reply = probe.syncReply = JSON.stringify({ ...JSON.parse(admin), ...content })
    const looked = await lookAtMachinePolicy(file).catch(() => ({ text: null }))
    expect(looked.text).toBeNull()
    resetAclMemoForTests()
    expect(readMachinePolicy(file)).toEqual({ text: null, state: 'present' })
    resetAclMemoForTests()
    await expect(readTrustedAdminManagedBytes(file)).resolves.toBeNull()
    resetAclMemoForTests()
    probe.sync = 0
    await askAboutMachinePolicyEarly(file)
    expect(readMachinePolicy(file)).toEqual({ text: null, state: 'present' })
    expect(probe.sync).toBe(0)
  })

  it('has no answer when the text changes while it is read', async () => {
    disk.afterRead = () => writeFileSync(file, '{"requireAuth":true,"provider":"x"}')
    await expect(lookAtMachinePolicy(file)).rejects.toThrow('changed while it was read')
    expect(disk.handles).toHaveLength(1)
  })
})

// Mode bits and symbolic links mean nothing to the real Windows file system.
describe.skipIf(REAL_PLATFORM === 'win32')('lookAtMachinePolicy off Windows', () => {
  beforeEach(() => {
    setPlatform('linux')
    disk.asRoot = true
    chmodSync(file, 0o644)
  })

  it('gives the text of a root file that only root can write', async () => {
    await expect(lookAtMachinePolicy(file)).resolves.toEqual({ text: POLICY, state: 'present' })
    expect(readMachinePolicy(file)).toEqual({ text: POLICY, state: 'present' })
  })

  it('gives no text for a file others can write', async () => {
    chmodSync(file, 0o666)
    await expect(lookAtMachinePolicy(file)).resolves.toEqual({ text: null, state: 'present' })
    expect(readMachinePolicy(file)).toEqual({ text: null, state: 'present' })
  })

  it('does not follow a symbolic link', async () => {
    const link = join(dir, 'link.json')
    symlinkSync(file, link)
    await expect(lookAtMachinePolicy(link)).rejects.toThrow()
    expect(readMachinePolicy(link).text).toBeNull()
  })
})
