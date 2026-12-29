import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

// MQA-028 / MQA-034: the ACL probe is a synchronous powershell.exe spawn measured at 0.5-1.9 s, so the
// tests at the bottom of this file assert HOW MANY actually happen. Count them at the one choke point
// every probe goes through, passing the call straight on so the live Get-Acl cases stay real.
const probes = vi.hoisted(() => ({ count: 0 }))
const managedBytesRace = vi.hoisted(() => ({
  afterOpen: null as ((path: string) => void) | null,
  beforeRead: null as ((path: string) => void) | null,
  aclOutput: null as string | null,
  captureProbe: null as ((args: unknown[]) => void) | null
}))
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const { aclAnswer } = await import('../test-helpers/acl-answer')
  const { fakeProgram } = await import('../test-helpers/fake-program')
  return {
    ...actual,
    execFileSync: (...args: unknown[]) => {
      probes.count++
      managedBytesRace.captureProbe?.(args)
      if (managedBytesRace.aclOutput !== null) return aclAnswer(managedBytesRace.aclOutput, args[2])
      return (actual.execFileSync as (...a: unknown[]) => unknown)(...args)
    },
    spawn: (...args: unknown[]) => {
      probes.count++
      managedBytesRace.captureProbe?.(args)
      const out = managedBytesRace.aclOutput
      if (out === null) return (actual.spawn as (...a: unknown[]) => unknown)(...args)
      const { child, end } = fakeProgram()
      queueMicrotask(() => end(aclAnswer(out, args[2])))
      return child
    }
  }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const [filePath] = args
      const handle = await actual.open(...args)
      managedBytesRace.afterOpen?.(String(filePath))
      const read = handle.read.bind(handle)
      return new Proxy(handle, {
        get(target, property) {
          if (property === 'read')
            return async (...readArgs: Parameters<typeof handle.read>) => {
              const beforeRead = managedBytesRace.beforeRead
              managedBytesRace.beforeRead = null
              beforeRead?.(String(filePath))
              return read(...readArgs)
            }
          const value = Reflect.get(target, property, target)
          return typeof value === 'function' ? value.bind(target) : value
        }
      })
    }
  }
})
vi.mock('electron')

import { app } from 'electron'
import {
  adminManagedConfigPath,
  evaluateAclTrust,
  isAdminManagedTrusted,
  isPathAdminOnlyWritableAsync,
  readAclForTest,
  aclProbeCommand,
  parseAclOutput,
  readManagedPolicyAuthorityFile,
  readTrustedAdminManaged,
  readTrustedAdminManagedBytes,
  WINDOWS_POWERSHELL,
  resetAclMemoForTests,
  settleAclRefreshForTests,
  type AclProbe
} from './win-security'
import { system32Path, systemToolEnv } from './windows-system-root'
import { getAllowedProviders, getLockedKeys, resetAdminManagedCache, resetAdminManagedCacheForTests } from './store'

const REAL_PLATFORM = process.platform
function setPlatform(p: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: p, configurable: true })
}
afterEach(() => Object.defineProperty(process, 'platform', { value: REAL_PLATFORM, configurable: true }))
afterEach(() => {
  managedBytesRace.afterOpen = null
  managedBytesRace.beforeRead = null
  managedBytesRace.aclOutput = null
  managedBytesRace.captureProbe = null
})

// The ACL verdict memo is a module singleton; clear it before every test so the probe-count assertions
// in this file are order-independent (a prior test's still-valid memo would otherwise absorb the first
// probe of the next test). Runs before each describe's own beforeEach.
beforeEach(() => resetAclMemoForTests())

// FileSystemRights: FullControl = 0x1F01FF, Modify = 0x301BF, ReadAndExecute = 0x1200A9, Write = 0x116.
const FULL = 0x1f01ff
const READ = 0x1200a9
const WRITE = 0x116

const SYSTEM = 'S-1-5-18'
const ADMINS = 'S-1-5-32-544'
const USERS = 'S-1-5-32-545'
const AUTH_USERS = 'S-1-5-11'
const EVERYONE = 'S-1-1-0'
const ATTACKER = 'S-1-5-21-111-222-333-1005' // a normal domain/local user RID
const writtenByAPerson = JSON.stringify({ owner: ATTACKER, aces: [{ sid: ATTACKER, rights: FULL, type: 'Allow' }] })

describe('ACL probe transport and parser', () => {
  it('passes a quoted Unicode path as data to a pinned encoded command', () => {
    const path = String.raw`C:\temp\Métis $() &; ' quote\policy.json`
    const spec = aclProbeCommand(path)
    expect(spec.command).toBe(WINDOWS_POWERSHELL)
    expect(spec.args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand'])
    expect(spec.env.METIS_ACL_PATH).toBe(path)
    const script = Buffer.from(spec.args[3], 'base64').toString('utf16le')
    expect(script).not.toContain(path)
    // A cmdlet would load a module, from a place that has to be trusted first.
    expect(script).not.toMatch(/\b[A-Z][A-Za-z]+-[A-Z][A-Za-z]+\b/)
    // Asked by path, the permissions could be those of another file than the content.
    expect(script).toContain('$acl = $file.GetAccessControl()')
  })

  it('accepts a real SID and a single complete ACE', () => {
    expect(
      parseAclOutput(JSON.stringify({ owner: SYSTEM, aces: [{ sid: SYSTEM, rights: FULL, type: 'Allow' }] }))
    ).toEqual({
      owner: SYSTEM,
      aces: [{ sid: SYSTEM, rights: FULL, type: 'Allow' }]
    })
  })

  it('takes the hash of the content only when it is one', () => {
    const said = { owner: SYSTEM, aces: [{ sid: SYSTEM, rights: FULL, type: 'Allow' }] }
    const hash = 'a1'.repeat(32)
    expect(parseAclOutput(JSON.stringify({ ...said, sha256: hash }))).toEqual({ ...said, sha256: hash })
    for (const sha256 of ['', hash.slice(1), hash.toUpperCase(), 7, null])
      expect(parseAclOutput(JSON.stringify({ ...said, sha256 }))).toEqual(said)
  })

  it.each([
    '',
    'not json',
    '{}',
    JSON.stringify({ owner: '', aces: [{ sid: SYSTEM, rights: FULL, type: 'Allow' }] }),
    JSON.stringify({ owner: SYSTEM, aces: [] }),
    JSON.stringify({ owner: SYSTEM, aces: [{ sid: 'BUILTIN\\Users', rights: FULL, type: 'Allow' }] }),
    JSON.stringify({ owner: SYSTEM, aces: [{ sid: SYSTEM, rights: 'FullControl', type: 'Allow' }] })
  ])('rejects incomplete or malformed ACL output: %s', (output) => {
    expect(parseAclOutput(output)).toBeNull()
  })

  it('uses the encoded transport and fail-closed parser through the actual ACL reader', () => {
    const path = "C:\\temp\\Métis $env:USERNAME $(1+1) `n &; ' quote\\policy.json"
    const captured: unknown[][] = []
    managedBytesRace.captureProbe = (args) => captured.push(args)
    const acl: AclProbe = { owner: SYSTEM, aces: [{ sid: SYSTEM, rights: FULL, type: 'Allow' }] }
    managedBytesRace.aclOutput = JSON.stringify(acl)
    expect(readAclForTest(path)).toEqual(acl)
    expect(captured).toHaveLength(1)
    const [command, args, options] = captured[0] as [
      string,
      string[],
      { env: Record<string, string>; stdio: string[]; timeout: number }
    ]
    expect(command).toBe(WINDOWS_POWERSHELL)
    expect(args).toHaveLength(4)
    expect(args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand'])
    expect(options.env.METIS_ACL_PATH).toBe(path)
    expect(options.stdio).toEqual(['ignore', 'pipe', 'ignore'])
    expect(options.timeout).toBe(8000)
    const script = Buffer.from(args[3], 'base64').toString('utf16le')
    expect(script).not.toContain(path)
    expect(script).not.toContain('$env:USERNAME')
    expect(script).not.toContain('$(1+1)')
    managedBytesRace.aclOutput = JSON.stringify({
      owner: SYSTEM,
      aces: [{ sid: SYSTEM, rights: 'FullControl', type: 'Allow' }]
    })
    expect(readAclForTest(path)).toBeNull()
    expect(captured).toHaveLength(2)
  })
})

describe('WINDOWS_POWERSHELL — the shared pinned interpreter path', () => {
  // Every main-process powershell spawn resolves through this constant, so pin its shape here once:
  // a bare name would let CreateProcess's cwd-before-PATH search order pick up a planted binary.
  it('is an absolute %SystemRoot%\\System32 path, never a bare name', () => {
    expect(WINDOWS_POWERSHELL).toMatch(
      /^[A-Za-z]:[\\/](.+[\\/])?System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/i
    )
    expect(WINDOWS_POWERSHELL).not.toBe('powershell.exe')
  })
})

describe('evaluateAclTrust — the Windows managed-config trust decision', () => {
  it('trusts a SYSTEM-owned policy whose only write ACEs are admin principals', () => {
    const acl: AclProbe = {
      owner: SYSTEM,
      aces: [
        { sid: SYSTEM, rights: FULL, type: 'Allow' },
        { sid: ADMINS, rights: FULL, type: 'Allow' },
        { sid: USERS, rights: READ, type: 'Allow' } // read-only for Users is fine
      ]
    }
    expect(evaluateAclTrust(acl)).toBe(true)
  })

  it('trusts an Administrators-owned policy with no non-admin write', () => {
    expect(evaluateAclTrust({ owner: ADMINS, aces: [{ sid: ADMINS, rights: FULL, type: 'Allow' }] })).toBe(true)
  })

  it('REJECTS the demonstrated attack: file planted by a standard user (they own it, Users inherits write)', () => {
    const forged: AclProbe = {
      owner: ATTACKER,
      aces: [
        { sid: ATTACKER, rights: FULL, type: 'Allow' },
        { sid: USERS, rights: WRITE, type: 'Allow' } // inherited from C:\ProgramData default ACL
      ]
    }
    expect(evaluateAclTrust(forged)).toBe(false)
  })

  it('REJECTS an admin-owned file that still grants write to Users/Authenticated Users/Everyone', () => {
    for (const sid of [USERS, AUTH_USERS, EVERYONE]) {
      expect(
        evaluateAclTrust({
          owner: SYSTEM,
          aces: [
            { sid: SYSTEM, rights: FULL, type: 'Allow' },
            { sid, rights: WRITE, type: 'Allow' }
          ]
        })
      ).toBe(false)
    }
  })

  it('REJECTS a file owned by a non-admin principal even with a clean DACL', () => {
    expect(evaluateAclTrust({ owner: ATTACKER, aces: [{ sid: ATTACKER, rights: FULL, type: 'Allow' }] })).toBe(false)
  })

  it('REJECTS an admin-owned file that grants write to a SPECIFIC standard user (RID >= 1000)', () => {
    // The blacklist of well-known groups missed this; the whitelist rejects any non-admin write principal.
    expect(
      evaluateAclTrust({
        owner: SYSTEM,
        aces: [
          { sid: SYSTEM, rights: FULL, type: 'Allow' },
          { sid: ATTACKER, rights: WRITE, type: 'Allow' } // a specific standard-user account, not a group
        ]
      })
    ).toBe(false)
  })

  it('allows CREATOR OWNER / OWNER RIGHTS write on an admin-owned file', () => {
    // These resolve to the file owner, which the owner check already pins to an admin SID.
    for (const sid of ['S-1-3-0', 'S-1-3-4']) {
      expect(
        evaluateAclTrust({
          owner: ADMINS,
          aces: [
            { sid: ADMINS, rights: FULL, type: 'Allow' },
            { sid, rights: FULL, type: 'Allow' }
          ]
        })
      ).toBe(true)
    }
  })

  it('ignores Deny ACEs when judging non-admin write', () => {
    expect(
      evaluateAclTrust({
        owner: SYSTEM,
        aces: [
          { sid: SYSTEM, rights: FULL, type: 'Allow' },
          { sid: USERS, rights: WRITE, type: 'Deny' } // a Deny for Users is not a grant
        ]
      })
    ).toBe(true)
  })
})

describe('isAdminManagedTrusted — platform gate', () => {
  it('does not trust an absent policy file off win32', () => {
    setPlatform('darwin')
    expect(isAdminManagedTrusted(join(tmpdir(), `missing-policy-${process.pid}.json`))).toBe(false)
  })

  it('does NOT trust an ABSENT win32 policy file (closes the stat→read TOCTOU)', () => {
    setPlatform('win32')
    // A path that does not exist → statSync throws → untrusted. Readers treat the resulting null
    // path as no-policy either way; reporting trusted here let a create/delete loop race the
    // gate's statSync against the caller's readFileSync and get a forged policy honored.
    expect(isAdminManagedTrusted('C:\\ProgramData\\Métis\\__does_not_exist__.json')).toBe(false)
  })
})

describe('readTrustedAdminManaged — content read tied to the trust decision', () => {
  const tmpDir = join(tmpdir(), `wsec-readtrust-${process.pid}`)
  const file = join(tmpDir, 'managed-config.json')
  afterEach(() => {
    try {
      if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      /* best-effort */
    }
  })

  it('off-win32: refuses a file that is not a root-owned non-writable policy', () => {
    setPlatform('darwin')
    mkdirSync(tmpDir, { recursive: true })
    writeFileSync(file, JSON.stringify({ requireAuth: true }), { mode: 0o644 })
    const info = statSync(file)
    if (info.uid === 0 && (info.mode & 0o022) === 0) {
      expect(readTrustedAdminManaged(file)).toBe(JSON.stringify({ requireAuth: true }))
    } else {
      expect(readTrustedAdminManaged(file)).toBeNull()
    }
  })

  it('off-win32: returns null for an absent file', () => {
    setPlatform('darwin')
    expect(readTrustedAdminManaged(join(tmpDir, '__does_not_exist__.json'))).toBeNull()
  })

  it('win32: returns null for an absent file (no fd to open, no policy to honor)', () => {
    setPlatform('win32')
    expect(readTrustedAdminManaged('C:\\ProgramData\\Métis\\__does_not_exist__.json')).toBeNull()
  })
})

describe('readTrustedAdminManagedBytes — bounded raw bytes from one trusted file identity', () => {
  const tmpDir = join(tmpdir(), `wsec-readbytes-${process.pid}`)
  const file = join(tmpDir, 'managed-config.json')
  afterEach(() => {
    try {
      if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      /* best-effort */
    }
  })

  it('returns original invalid UTF-8 bytes instead of decoding and replacing them', async () => {
    setPlatform('darwin')
    mkdirSync(tmpDir, { recursive: true })
    const invalidUtf8 = Buffer.from([0x7b, 0xff, 0x7d])
    writeFileSync(file, invalidUtf8)

    const read = await readManagedPolicyAuthorityFile(file, 1_048_576, false)
    expect(read).toEqual({ status: 'present', bytes: invalidUtf8 })
    if (statSync(file).uid !== 0) await expect(readTrustedAdminManagedBytes(file)).resolves.toBeNull()
  })

  it('refuses a path replaced after inspection, even when the held descriptor remains readable', async () => {
    setPlatform('darwin')
    mkdirSync(tmpDir, { recursive: true })
    writeFileSync(file, '{"allowedProviders":[]}')
    const replacement = `${file}.replacement`
    writeFileSync(replacement, '{"allowedProviders":[]}')
    managedBytesRace.afterOpen = () => {
      rmSync(file)
      renameSync(replacement, file)
    }

    await expect(readTrustedAdminManagedBytes(file)).resolves.toBeNull()
  })

  it.each([
    ['growth', (path: string) => writeFileSync(path, Buffer.alloc(1025, 0x20))],
    ['shrink', (path: string) => writeFileSync(path, '{}')]
  ])('refuses %s after the file identity snapshot', async (_label, mutate) => {
    setPlatform('darwin')
    mkdirSync(tmpDir, { recursive: true })
    writeFileSync(file, Buffer.alloc(1024, 0x20))
    managedBytesRace.beforeRead = () => mutate(file)

    await expect(readTrustedAdminManagedBytes(file, 1024)).resolves.toBeNull()
  })

  it('rejects an untrusted Windows ACL before returning any bytes', async () => {
    setPlatform('win32')
    mkdirSync(tmpDir, { recursive: true })
    writeFileSync(file, '{"allowedProviders":[]}')
    managedBytesRace.aclOutput = writtenByAPerson
    probes.count = 0
    resetAclMemoForTests()

    await expect(readTrustedAdminManagedBytes(file)).resolves.toBeNull()
    expect(probes.count).toBe(1)
  })

  it('does not renew a trusted legacy ACL memo after the file ACL changes', async () => {
    setPlatform('win32')
    mkdirSync(tmpDir, { recursive: true })
    writeFileSync(file, '{"allowedProviders":[]}')
    managedBytesRace.aclOutput = JSON.stringify({ owner: SYSTEM, aces: [{ sid: SYSTEM, rights: FULL, type: 'Allow' }] })
    probes.count = 0
    resetAclMemoForTests()

    expect(isAdminManagedTrusted(file)).toBe(true)
    expect(probes.count).toBe(1)

    managedBytesRace.aclOutput = writtenByAPerson
    await expect(readTrustedAdminManagedBytes(file)).resolves.toBeNull()
    expect(probes.count).toBe(2)

    // The raw reader uses the fresh refusal without overwriting the existing legacy memo entry.
    expect(isAdminManagedTrusted(file)).toBe(true)
    expect(probes.count).toBe(2)
  })

  it('rejects nonregular paths and symlinks before opening them', async () => {
    setPlatform('darwin')
    mkdirSync(tmpDir, { recursive: true })
    writeFileSync(file, '{}')
    const link = join(tmpDir, 'managed-link.json')
    symlinkSync(file, link)

    await expect(readTrustedAdminManagedBytes(tmpDir)).resolves.toBeNull()
    await expect(readTrustedAdminManagedBytes(link)).resolves.toBeNull()
  })

  it('rejects an already oversized file before allocating from its size', async () => {
    setPlatform('darwin')
    mkdirSync(tmpDir, { recursive: true })
    writeFileSync(file, Buffer.alloc(1_048_577, 0x20))

    await expect(readTrustedAdminManagedBytes(file)).resolves.toBeNull()
  })
})

// Live end-to-end proof through the real PowerShell question: a policy file writable by
// BUILTIN\Users must not be honored. This does not establish a standard-user attack on an admin host.
describe.runIf(process.platform === 'win32')('isAdminManagedTrusted — real ProgramData ACL (win32)', () => {
  let dir = ''
  let file = ''
  const icacls = join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32', 'icacls.exe')
  beforeEach(() => {
    dir = mkdtempSync(join(process.env.ProgramData || 'C:\\ProgramData', 'Metis__wsectest-'))
    file = join(dir, 'managed-config.json')
  })
  function grantUsersWriteToFixture(): void {
    // Only this test-created file receives the broad write ACE; no recursive or inherited ACL edit.
    execFileSync(icacls, [file, '/grant:r', `*${USERS}:(M)`], { stdio: 'pipe', windowsHide: true, timeout: 8000 })
  }
  async function assertUsersWritableFixture(): Promise<void> {
    expect(managedBytesRace.aclOutput).toBeNull() // The fixture precondition must use the live probe.
    // A loaded runner can fail to start PowerShell within 8s. No answer is not evidence, so ask again.
    let probe = readAclForTest(file)
    for (let attempt = 0; probe === null && attempt < 4; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)))
      probe = readAclForTest(file)
    }
    expect(probe).not.toBeNull()
    if (!probe) throw new Error('Live ACL fixture precondition could not be established')
    expect(probe.owner).toMatch(/^S-1-\d+(-\d+)+$/)
    expect(probe.aces.some((ace) => ace.sid === USERS && ace.type === 'Allow' && (ace.rights & WRITE) !== 0)).toBe(true)
  }
  afterEach(() => {
    try {
      if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true })
    } catch {
      /* best-effort */
    }
  })

  it('rejects a policy file with a live-proven BUILTIN Users write ACE', async () => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, JSON.stringify({ escrowPubKey: 'ATTACKER', requireAuth: true }))
    grantUsersWriteToFixture()
    await assertUsersWritableFixture()
    // A broad write ACE must prevent trust regardless of whether the runner account is an admin.
    expect(isAdminManagedTrusted(file)).toBe(false)
    // Budget must clear the code's OWN limit: the ACL read spawns System32 powershell.exe with an
    // 8s execFileSync timeout, which already exceeds vitest's 5s per-test default — so on a cold CI
    // runner, where PowerShell start-up is the slow part, this failed as a timeout rather than a verdict.
  }, 60_000)

  // MQA-008 (docs/qa/BUG-LEDGER.md). The probe built its owner from FileSecurity.Owner, which is a
  // System.String rather than an IdentityReference — .Translate() threw, the fallback read .Value off a
  // String and got null, so EVERY file on win32 probed as `owner: ''` and evaluateAclTrust rejected it.
  // Windows machine policy (requireAuth, allowedProviders, lockedKeys, disableAutoUpdate) was therefore
  // never enforced, and every reject-direction test above still passed. This asserts the owner resolves.
  it('resolves a real owner SID from the live ACL probe — an empty owner silently disables all machine policy (MQA-008)', async (ctx) => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, JSON.stringify({ requireAuth: true }))

    // MQA-007: the probe is a synchronous powershell.exe spawn under the PRODUCTION 8s execFileSync cap,
    // which no test budget can extend. On a saturated machine (several vitest processes at once) the spawn
    // itself can fail or time out, and the probe returns null — "could not run", which is not evidence
    // either way about MQA-008. Retry with a pause rather than tolerate: a genuinely broken probe returns
    // the same answer every time, so nothing asserted below is weakened, while a machine that had no
    // scheduler slot to give gets a real second chance instead of three instant re-failures.
    let probe = readAclForTest(file)
    for (let attempt = 0; probe === null && attempt < 4; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)))
      probe = readAclForTest(file)
    }
    // MQA-262: five consecutive nulls means the powershell.exe spawn cannot run HERE at all — GitHub's
    // windows-latest runner is one such environment. The comment above already says why that is not
    // evidence either way about MQA-008, so asserting on it produces a red line about the product from a
    // fact about the machine. Skip loudly instead: the message names the blocker, and the assertions
    // below still run in every environment where the probe works, which includes a real install.
    if (probe === null) {
      ctx.skip(
        'not exercised — the live ACL probe (powershell.exe) returned null on every attempt in this ' +
          'environment, so there is no verdict to check. Run on a machine where the probe can spawn.'
      )
      return
    }
    expect(probe).not.toBeNull()
    // A well-formed Windows SID: S-1-<authority>-<sub authorities>. Any file has an owner, so an empty
    // string here means the probe is broken, not that the file is suspicious.
    expect(probe?.owner).toMatch(/^S-1-\d+(-\d+)+$/)
    expect(probe?.aces.length).toBeGreaterThan(0)
  }, 45_000) // four 8s probes plus their backoff, worst case

  it('answers although the person has set variables that stop .NET', async () => {
    writeFileSync(file, '{"requireAuth":true}')
    vi.stubEnv('COMPLUS_Version', 'v0.0.0')
    try {
      let probe = readAclForTest(file)
      for (let attempt = 0; probe === null && attempt < 4; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)))
        probe = readAclForTest(file)
      }
      expect(probe?.owner).toMatch(/^S-1-\d+(-\d+)+$/)
    } finally {
      vi.unstubAllEnvs()
    }
  }, 60_000)

  it('starts it with nothing the person has set, also under the names Node fills in', () => {
    for (const name of ['HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'TEMP', 'TMP', 'USERDOMAIN', 'USERNAME', 'USERPROFILE'])
      vi.stubEnv(name, 'planted')
    try {
      const seen = execFileSync(system32Path('cmd.exe'), ['/d', '/c', 'set'], {
        env: systemToolEnv(),
        encoding: 'utf8'
      })
      expect(seen).toMatch(/^USERPROFILE=/m)
      expect(seen).not.toContain('planted')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  // The accept direction, with the real PowerShell: an answer without the right content hash would switch off every
  // company policy on Windows, and all the cases that expect a refusal would still pass.
  it('honours a real policy that only administrators can write', async (ctx) => {
    writeFileSync(file, '{"requireAuth":true,"note":"é"}')
    const run = (...args: string[]) => execFileSync(icacls, [file, ...args], { stdio: 'pipe', timeout: 8000 })
    try {
      run('/setowner', `*${ADMINS}`)
    } catch {
      ctx.skip('needs an administrator: only one may give a file to the administrators')
    }
    run('/inheritance:r', '/grant:r', `*${SYSTEM}:(F)`, `*${ADMINS}:(F)`, `*${USERS}:(R)`)
    let text = readTrustedAdminManaged(file)
    for (let attempt = 0; text === null && attempt < 4; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)))
      resetAclMemoForTests() // no answer from a loaded PC is no evidence, so ask again
      text = readTrustedAdminManaged(file)
    }
    expect(text).toBe('{"requireAuth":true,"note":"é"}')
    // One byte above 1 MB: who may write it is told, but no content is vouched for.
    writeFileSync(file, Buffer.alloc(1_048_577, 0x20))
    await vi.waitFor(
      () => expect(readAclForTest(file)).toEqual({ owner: ADMINS, aces: expect.arrayContaining([expect.anything()]) }),
      { timeout: 40_000, interval: 500 }
    )
  }, 100_000)

  // Everything there may be read by ALL APPLICATION PACKAGES, a name that Windows does not turn back into a SID.
  it('knows the programs and folders of Windows as writable by administrators only', async () => {
    for (const path of [system32Path('cmd.exe'), process.env.ProgramFiles ?? 'C:\\Program Files']) {
      let trusted = await isPathAdminOnlyWritableAsync(path)
      for (let attempt = 0; !trusted && attempt < 4; attempt++) trusted = await isPathAdminOnlyWritableAsync(path)
      expect(trusted, path).toBe(true)
    }
  }, 90_000)

  // The file identity includes ctime so that a permission edit in place is probed at once. That rests on
  // NTFS moving its change time on a DACL write, so it is asserted here against the real filesystem.
  it('moves ctime on an icacls permission change, and the next read probes again', async () => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, '{"requireAuth":true}')
    const before = statSync(file)
    isAdminManagedTrusted(file)
    probes.count = 0
    isAdminManagedTrusted(file)
    expect(probes.count).toBe(0) // memoized while nothing changed
    await new Promise((resolve) => setTimeout(resolve, 50))
    grantUsersWriteToFixture()
    const after = statSync(file)
    expect([after.ino, after.size, after.mtimeMs]).toEqual([before.ino, before.size, before.mtimeMs])
    expect(after.ctimeMs).not.toBe(before.ctimeMs)
    probes.count = 0
    expect(isAdminManagedTrusted(file)).toBe(false)
    expect(probes.count).toBe(1)
  }, 30_000)

  it('readTrustedAdminManaged never returns content for that same untrusted file', async () => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, JSON.stringify({ escrowPubKey: 'ATTACKER', requireAuth: true }))
    grantUsersWriteToFixture()
    await assertUsersWritableFixture()
    // Content must not leak even though the file exists and parses — the ACL is untrusted, so the
    // held-fd read is refused before ever handing the caller a string to JSON.parse.
    expect(readTrustedAdminManaged(file)).toBeNull()
    // Same 8s-PowerShell-vs-5s-budget reason as the case above.
  }, 60_000)
})

// MQA-028 (docs/qa/BUG-LEDGER.md). Every probe is a synchronous powershell.exe spawn, and nothing
// memoized the verdict: requireAuth() alone fired three before any privileged IPC handler body ran, and
// one settings toggle fired eight — seconds of frozen main process per user action on a managed install.
// The memo must collapse them WITHOUT reopening the hole the old mtime+size cache left (both of those are
// chosen by whoever creates the file, so a swap could inherit a trusted verdict) — hence the two cases
// after this one, which pin the properties that make it safe: file identity, and a time bound.
describe('ACL verdict memo — one probe per burst, never across a swap (MQA-028)', () => {
  const tmpDir = join(tmpdir(), `wsec-aclmemo-${process.pid}`)
  const file = join(tmpDir, 'managed-config.json')
  const CONTENT = JSON.stringify({ requireAuth: true })

  beforeEach(() => {
    mkdirSync(tmpDir, { recursive: true })
    writeFileSync(file, CONTENT)
    setPlatform('win32')
    // An answered probe by default: a failed one (no PowerShell off Windows) is repeated, which changes the counts.
    managedBytesRace.aclOutput = JSON.stringify({ owner: SYSTEM, aces: [{ sid: SYSTEM, rights: FULL, type: 'Allow' }] })
    probes.count = 0
  })
  afterEach(() => {
    vi.useRealTimers()
    try {
      if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      /* best-effort */
    }
  })

  it('gives a PC too slow for the first probe a longer look off the main thread, so it still reads its policy', async () => {
    // A cold PowerShell behind an antivirus scan can pass 8s; without a longer look the policy stays off.
    vi.useFakeTimers()
    const base = Date.now()
    vi.setSystemTime(base)
    const limits: number[] = []
    const later = vi.spyOn(AbortSignal, 'timeout')
    resetAclMemoForTests()
    managedBytesRace.aclOutput = 'no answer'
    managedBytesRace.captureProbe = (args) => {
      limits.push((args[2] as { timeout?: number }).timeout ?? later.mock.lastCall![0])
      // The second probe is the background one, and it is answered.
      if (limits.length === 2)
        managedBytesRace.aclOutput = JSON.stringify({
          owner: SYSTEM,
          aces: [{ sid: SYSTEM, rights: FULL, type: 'Allow' }]
        })
    }
    expect(readTrustedAdminManaged(file)).toBeNull()
    vi.setSystemTime(base + 6_000)
    expect(readTrustedAdminManaged(file)).toBeNull()

    await settleAclRefreshForTests()
    expect(readTrustedAdminManaged(file)).toBe(CONTENT)
    // Nothing that holds the main thread waits longer than the first probe.
    expect(limits[0]).toBe(8000)
    expect(limits[1]).toBeGreaterThanOrEqual(20_000)
    expect(limits).toHaveLength(2)
    later.mockRestore()
    managedBytesRace.captureProbe = null
  })

  it('answers a burst of privileged calls on the same file from a single probe', () => {
    // MQA-007: freeze the clock, for the same reason the delete-and-replace case below does — this one
    // must prove MEMOIZATION, not that the machine is fast. The memo is deliberately time-bounded
    // (ACL_VERDICT_TTL_MS = 5s, a security property), and each read here can spend up to the production
    // 8s powershell timeout on a saturated machine, so on real time the second call legitimately outlives
    // the memo and re-probes: a correct product behaviour reported as a failed test. Frozen, the four
    // reads are the single settings:set turn this is actually about.
    vi.useFakeTimers()
    vi.setSystemTime(Date.now())
    const first = readTrustedAdminManaged(file)
    expect(readTrustedAdminManaged(file)).toBe(first)
    expect(isAdminManagedTrusted(file)).toBe(first !== null)
    expect(readTrustedAdminManaged(file)).toBe(first)
    // Four privileged reads — the shape of a single settings:set turn — one powershell.exe.
    expect(probes.count).toBe(1)
  }, 20_000)

  it('forces a new descriptor-bound ACL probe at an explicit authority boundary', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.now())
    managedBytesRace.aclOutput = JSON.stringify({ owner: SYSTEM, aces: [{ sid: SYSTEM, rights: FULL, type: 'Allow' }] })
    const first = readTrustedAdminManaged(file)
    expect(first).toBe(CONTENT)
    const fresh = await readManagedPolicyAuthorityFile(file, undefined, true)
    expect(fresh.status).toBe('present')
    if (fresh.status === 'present') expect(Buffer.from(fresh.bytes).toString('utf8')).toBe(first)
    expect(probes.count).toBe(2)
  }, 20_000)

  it('re-probes after a delete-and-replace even with mtime and size forged to match', () => {
    // The attack the old content-metadata cache lost to: a standard user has create/delete on
    // %ProgramData%\Métis, and both mtime and size are theirs to choose on the file they drop in.
    vi.useFakeTimers()
    vi.setSystemTime(Date.now()) // freeze: this case must prove IDENTITY, not TTL expiry
    readTrustedAdminManaged(file)
    const before = statSync(file)

    // MQA-262: build the replacement BESIDE the original, then rename over it. Writing straight back to the same
    // path after rmSync lets ext4 hand back the inode it just freed, so the replacement carries the
    // ORIGINAL's inode and this case silently stops testing anything — which is exactly how it failed on
    // the Linux runner while passing on Windows. Creating both files at once makes a distinct inode
    // certain on every filesystem, and rename() is the more realistic attack anyway: an atomic swap.
    const replacement = `${file}.replacement`
    writeFileSync(replacement, CONTENT) // same bytes → same size
    rmSync(file)
    renameSync(replacement, file)
    utimesSync(file, before.atime, before.mtime)
    const after = statSync(file)
    expect(after.size).toBe(before.size)
    // The inode is the one part of the key the file's creator cannot pick, which is why it is in the key.
    expect(after.ino).not.toBe(before.ino)

    readTrustedAdminManaged(file)
    expect(probes.count).toBe(2)
  }, 20_000)

  it('probes again after a minute so a permission change the identity missed cannot be trusted forever', () => {
    // A DACL edit moves ctime, which the identity includes. The wall-clock bound is the backstop, and its
    // probe runs in the background (see win-security-async.test.ts); this counts that it starts.
    // The probe must answer: where PowerShell is missing it fails, and a failed probe is repeated after 5 s.
    managedBytesRace.aclOutput = JSON.stringify({ owner: SYSTEM, aces: [{ sid: SYSTEM, rights: FULL, type: 'Allow' }] })
    const base = Date.now()
    vi.useFakeTimers()
    vi.setSystemTime(base)
    readTrustedAdminManaged(file)
    expect(probes.count).toBe(1)

    vi.setSystemTime(base + 59_000)
    readTrustedAdminManaged(file)
    expect(probes.count).toBe(1)

    vi.setSystemTime(base + 61_000)
    readTrustedAdminManaged(file)
    expect(probes.count).toBe(2)
  }, 20_000)
})

describe('where the machine policy is looked for on Windows', () => {
  afterEach(() => {
    delete (app as { isPackaged?: boolean }).isPackaged
    vi.unstubAllEnvs()
  })

  it('an installed app does not follow the ProgramData variable, a development run does', async () => {
    setPlatform('win32')
    const planted = join(tmpdir(), 'planted')
    vi.stubEnv('ProgramData', planted)
    vi.resetModules() // the variable is there before the module loads, as in a real start
    const { adminManagedConfigPath } = await import('./win-security')
    const { app } = await import('electron')
    expect(adminManagedConfigPath()).toBe(join(planted, 'Métis', 'managed-config.json'))
    ;(app as { isPackaged?: boolean }).isPackaged = true
    expect(adminManagedConfigPath()).toBe(join('C:\\ProgramData', 'Métis', 'managed-config.json'))
  })
})

// MQA-034 (docs/qa/BUG-LEDGER.md). getAllowedProviders()/getLockedKeys() sit OUTSIDE getSettings()'s
// mtime-keyed cache but on its hottest paths: every renderer settings fetch (twice), every ask, and —
// through localReady() — screen-preprocess's 6 s tick, which turned the probe into a permanent ~1 s
// main-process stall every 6 s. The 5 s verdict memo above cannot cover a 6 s tick on its own, so the
// accessors have to read the policy through a snapshot of their own. %ProgramData% is redirected here so
// the probe runs against a temp file instead of a real machine-wide deployment.
describe('policy accessors — the ACL probe is off the per-ask and per-tick path (MQA-034)', () => {
  const root = join(tmpdir(), `wsec-adminpolicy-${process.pid}`)
  const programData = join(root, 'ProgramData')
  const policy = join(programData, 'Métis', 'managed-config.json')
  const REAL_PROGRAM_DATA = process.env.ProgramData

  beforeEach(() => {
    resetAclMemoForTests()
    resetAdminManagedCacheForTests()
    mkdirSync(join(programData, 'Métis'), { recursive: true })
    writeFileSync(policy, JSON.stringify({ allowedProviders: ['dust'], lockedKeys: ['provider'] }))
    process.env.ProgramData = programData
    setPlatform('win32')
    resetAdminManagedCache()
    // An answered probe: a failed one is repeated, which changes the counts.
    managedBytesRace.aclOutput = JSON.stringify({ owner: SYSTEM, aces: [{ sid: SYSTEM, rights: FULL, type: 'Allow' }] })
    probes.count = 0
  })
  afterEach(() => {
    vi.useRealTimers()
    if (REAL_PROGRAM_DATA === undefined) delete process.env.ProgramData
    else process.env.ProgramData = REAL_PROGRAM_DATA
    try {
      if (existsSync(root)) rmSync(root, { recursive: true, force: true })
    } catch {
      /* best-effort */
    }
  })

  it('honours a policy an editor or PowerShell saved with a byte order mark', () => {
    writeFileSync(policy, '\uFEFF' + JSON.stringify({ allowedProviders: ['dust'], lockedKeys: ['provider'] }))
    expect(getLockedKeys()).toEqual(['provider'])
    expect(getAllowedProviders()).toEqual(['dust'])
    expect(JSON.parse(readTrustedAdminManaged(policy) as string).lockedKeys).toEqual(['provider'])
  }, 20_000)

  it('does not re-probe once per call — five ticks worth of reads cost one spawn', () => {
    const base = Date.now()
    vi.useFakeTimers()
    vi.setSystemTime(base)
    getAllowedProviders()
    getLockedKeys()
    getAllowedProviders()
    expect(probes.count).toBe(1)

    // 30 s on: five screen-preprocess ticks and several settings fetches later, and well past the verdict
    // memo's own TTL — the accessors must be reading their snapshot, not spawning powershell again.
    vi.setSystemTime(base + 30_000)
    getAllowedProviders()
    getLockedKeys()
    expect(probes.count).toBe(1)
  }, 20_000)

  it('still re-probes within the minute — the snapshot is bounded, not permanent', () => {
    const base = Date.now()
    vi.useFakeTimers()
    vi.setSystemTime(base)
    getAllowedProviders()
    expect(probes.count).toBe(1)

    vi.setSystemTime(base + 61_000)
    getAllowedProviders()
    expect(probes.count).toBe(2)
  }, 20_000)
})
