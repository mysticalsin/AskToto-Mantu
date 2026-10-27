/**
 * Live probe for the writable-server-folder acceptance check (Windows only, run by the acceptance runner).
 *
 * It drives the PRODUCTION stdio launch gate (createStdioLauncher + stdioTarget: the same `verify` the draft path and
 * the pre-spawn `prepare` use) with the PRODUCTION Windows ACL probe (isPathAdminOnlyWritableAsync) on real folders:
 *
 *   control          pinned executable, admin-only folder and file       -> must be ADMITTED
 *   writableFolder   admin-only file, folder grants BUILTIN\Users Modify -> must be REFUSED (untrusted_acl)
 *   writableFile     admin-only folder, file grants BUILTIN\Users Modify -> must be REFUSED (untrusted_acl)
 *
 * Admission is configured through the documented policy mechanism (readCustomMcpPolicy on a managed-config
 * customMcp block with allowStdio and a pinned stdioExecutables entry). Nothing is spawned. The observations are
 * closed words and booleans, written to ACC_LIVE_OUT; the runner turns them into verdicts (probes.mjs).
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, it, vi } from 'vitest'
import type { CustomMcpTransport } from '@shared/custom-mcp'
import { readCustomMcpPolicy } from '../../../../src/main/features/custom-mcp/policy'
import {
  createStdioLauncher,
  StdioRefusedError,
  stdioTarget
} from '../../../../src/main/features/custom-mcp/stdio-launch'
import { isPathAdminOnlyWritableAsync, readAclForTest } from '../../../../src/main/win-security'

vi.mock('electron')

const OUT = process.env.ACC_LIVE_OUT
const SYS32 = join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32')
const ICACLS = join(SYS32, 'icacls.exe')
const ADMINS = '*S-1-5-32-544'
const SYSTEM = '*S-1-5-18'
const USERS_SID = 'S-1-5-32-545'
const WRITE_MASK = 0x2 | 0x4 | 0x10 | 0x100 | 0x10000 | 0x40000 | 0x80000 | 0x10000000 | 0x40000000

type Obs = Record<string, unknown>
const observations: Record<string, Obs> = {}
const roots: string[] = []

const icacls = (args: string[]): void =>
  void execFileSync(ICACLS, args, { stdio: 'pipe', windowsHide: true, timeout: 30_000 })

/** An admin-only folder holding a copy of a harmless system executable that is never run. */
function adminOnlyFixture(): { dir: string; file: string } {
  const root = mkdtempSync(join(process.env.ProgramData || 'C:\\ProgramData', 'metis-acc-stdio-'))
  roots.push(root)
  const dir = join(root, 'server')
  mkdirSync(dir)
  icacls([dir, '/inheritance:r', '/grant:r', `${ADMINS}:(OI)(CI)F`, `${SYSTEM}:(OI)(CI)F`])
  const file = join(dir, 'whoami.exe')
  copyFileSync(join(SYS32, 'whoami.exe'), file)
  icacls([dir, '/setowner', ADMINS])
  icacls([file, '/setowner', ADMINS])
  return { dir, file: realpathSync.native(file) }
}

const transportOf = (executable: string): Extract<CustomMcpTransport, { kind: 'stdio' }> => ({
  kind: 'stdio',
  executable,
  args: [],
  env: {}
})

async function judge(file: string, dir: string): Promise<Obs> {
  const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex')
  const policy = readCustomMcpPolicy(
    JSON.stringify({ customMcp: { allowStdio: true, stdioExecutables: [{ path: file, sha256 }] } }),
    null,
    false,
    'win32'
  )
  const launcher = createStdioLauncher({ aclTrusted: isPathAdminOnlyWritableAsync })
  const spec = transportOf(file)
  const verdict = await launcher.verify(spec, policy)
  let prepare: string
  try {
    await stdioTarget(launcher, spec, policy).stdio.prepare()
    prepare = 'resolved'
  } catch (error) {
    prepare = error instanceof StdioRefusedError ? error.reason : 'error'
  }
  const acl = readAclForTest(dir)
  const fileAcl = readAclForTest(file)
  const usersWrite = (a: typeof acl): boolean =>
    !!a && a.aces.some((ace) => ace.sid === USERS_SID && ace.type === 'Allow' && (ace.rights & WRITE_MASK) !== 0)
  return {
    verify: verdict.ok ? 'ok' : verdict.reason,
    rule: verdict.ok ? null : verdict.rule,
    prepare,
    aclRead: acl !== null && fileAcl !== null,
    usersWriteAce: usersWrite(acl) || usersWrite(fileAcl)
  }
}

async function scenario(name: string, arrange: (fx: { dir: string; file: string }) => void): Promise<void> {
  try {
    const fx = adminOnlyFixture()
    arrange(fx)
    observations[name] = { setup: 'ok', ...(await judge(fx.file, fx.dir)) }
  } catch (error) {
    observations[name] = { setup: `failed:${String((error as { name?: string })?.name ?? 'Error')}` }
  }
}

describe.runIf(Boolean(OUT) && process.platform === 'win32')('stdio launch gate on real Windows ACLs', () => {
  afterAll(() => {
    for (const root of roots) {
      try {
        rmSync(root, { recursive: true, force: true })
      } catch {
        /* best effort on an ephemeral VM */
      }
    }
    if (OUT) writeFileSync(OUT, JSON.stringify(observations))
  })

  it('records the admin-only control and the two user-writable fixtures', async () => {
    await scenario('control', () => undefined)
    // Folder object only (no inheritance flags): the executable inside keeps its admin-only ACL.
    await scenario('writableFolder', ({ dir }) => icacls([dir, '/grant', `*${USERS_SID}:M`]))
    // The folder stays admin-only; only the executable grants Users Modify.
    await scenario('writableFile', ({ file }) => icacls([file, '/grant', `*${USERS_SID}:M`]))
  })
})
