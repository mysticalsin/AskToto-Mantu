import { describe, expect, it, vi } from 'vitest'
import type { CustomMcpTransport } from '@shared/custom-mcp'
import { readCustomMcpPolicy } from './policy'
import { createStdioLauncher } from './stdio-launch'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  shell: { openPath: vi.fn() }
}))

const HASH = 'a'.repeat(64)
const stdio = (executable: string, args: string[] = []): Extract<CustomMcpTransport, { kind: 'stdio' }> => ({
  kind: 'stdio',
  executable,
  args,
  env: {}
})
const winSpawn = {
  platform: 'win32' as const,
  cmdShimSpawn: (bin: string, args: string[]) => ({ command: 'cmd.exe', args: ['/c', bin, ...args] }),
  resolveManagedNode: () => ({ node: 'C:\\Program Files\\Metis\\node.exe' })
}

/** Every filesystem touch (realpath, ACL probe, hash) is recorded; a refused path must record none. */
function seam() {
  const realpath = vi.fn((p: string) => p)
  const aclTrusted = vi.fn(async () => true)
  const hashFile = vi.fn(async () => HASH)
  const launcher = createStdioLauncher({
    platform: 'win32',
    realpath,
    aclTrusted,
    hashFile,
    spawnDeps: winSpawn,
    baseEnv: { SystemRoot: 'C:\\Windows' }
  })
  const touched = () => realpath.mock.calls.length + aclTrusted.mock.calls.length + hashFile.mock.calls.length
  return { launcher, touched }
}

const policyPinning = (pinPath: string) =>
  readCustomMcpPolicy(
    JSON.stringify({
      customMcp: {
        allowStdio: true,
        stdioExecutables: [{ path: pinPath, sha256: HASH }],
        servers: [{ command: { path: pinPath, sha256: HASH, args: [] } }]
      }
    }),
    null,
    false,
    'win32'
  )

const BAD_PATHS = [
  '\\\\host\\share\\a.exe',
  '//host/share/a.exe',
  '\\\\?\\UNC\\host\\share\\a.exe',
  '\\\\?\\C:\\Tools\\a.exe',
  '\\\\.\\pipe\\a',
  'C:a.exe',
  'a.exe',
  '\\rooted\\a.exe'
]

describe('stdio launcher refuses UNC, device and drive-relative paths before any filesystem call', () => {
  it.each(BAD_PATHS)('registration command %s', async (bad) => {
    const { launcher, touched } = seam()
    const policy = policyPinning('C:\\Tools\\a.exe')
    expect(await launcher.verify(stdio(bad), policy)).toMatchObject({ ok: false, reason: 'not_pinned' })
    expect(launcher.pinned(stdio(bad), policy)).toBe(false)
    expect(launcher.listed(stdio(bad), policy)).toEqual({ listed: false })
    expect(touched()).toBe(0)
  })

  it.each(BAD_PATHS)('node-mode script argument %s', async (bad) => {
    const { launcher, touched } = seam()
    const policy = policyPinning('C:\\Tools\\s.js')
    expect(await launcher.verify(stdio('node', [bad]), policy)).toMatchObject({ ok: false, reason: 'not_pinned' })
    expect(launcher.pinned(stdio('node', [bad]), policy)).toBe(false)
    expect(touched()).toBe(0)
  })

  it('a UNC admin pin is never resolved either', async () => {
    const { launcher, touched } = seam()
    const policy = policyPinning('\\\\host\\share\\a.exe')
    expect(launcher.pinned(stdio('C:\\Tools\\a.exe'), policy)).toBe(false)
    expect(touched()).toBe(0)
  })

  it('a leading // is refused on posix too', async () => {
    const realpath = vi.fn((p: string) => p)
    const launcher = createStdioLauncher({ platform: 'darwin', realpath, hashFile: async () => HASH })
    const policy = readCustomMcpPolicy(
      JSON.stringify({ customMcp: { allowStdio: true, stdioExecutables: [{ path: '/opt/a', sha256: HASH }] } }),
      null
    )
    expect(await launcher.verify(stdio('//host/share/a'), policy)).toMatchObject({ ok: false, reason: 'not_pinned' })
    expect(realpath).not.toHaveBeenCalled()
  })

  it('a normal drive path still verifies (control)', async () => {
    const { launcher, touched } = seam()
    expect(await launcher.verify(stdio('C:\\Tools\\a.exe'), policyPinning('C:\\Tools\\a.exe'))).toMatchObject({
      ok: true
    })
    expect(touched()).toBeGreaterThan(0)
  })
})
