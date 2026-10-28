import { describe, expect, it, vi } from 'vitest'
import type { CustomMcpTransport } from '@shared/custom-mcp'
import { readCustomMcpPolicy, serverKey } from './policy'
import { createStdioLauncher } from './stdio-launch'
import { StdioTransport, type StdioChild } from './stdio-transport'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  shell: { openPath: vi.fn() }
}))

const HASH = 'a'.repeat(64)
const MANAGED_NODE = 'C:\\Program Files\\Metis\\node.exe'
const stdio = (
  executable: string,
  args: string[] = [],
  env: Record<string, string> = {}
): Extract<CustomMcpTransport, { kind: 'stdio' }> => ({ kind: 'stdio', executable, args, env })

const spawnDeps = (verbatim = false) => ({
  platform: 'win32' as const,
  cmdShimSpawn: (bin: string, args: string[]) => ({
    command: 'C:\\Windows\\System32\\cmd.exe',
    args: ['/d', '/s', '/c', `"${bin} ${args.join(' ')}"`],
    ...(verbatim ? { windowsVerbatimArguments: true } : {})
  }),
  resolveManagedNode: () => ({ node: MANAGED_NODE })
})

function winLauncher(acl: (p: string) => boolean = () => true, verbatim = false) {
  return createStdioLauncher({
    platform: 'win32',
    realpath: (p) => p,
    hashFile: async () => HASH,
    aclTrusted: async (p) => acl(p),
    listChildren: async () => [],
    spawnDeps: spawnDeps(verbatim),
    baseEnv: { SystemRoot: 'C:\\Windows' }
  })
}

const policyWith = (command: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  readCustomMcpPolicy(
    JSON.stringify({
      customMcp: {
        allowStdio: true,
        stdioExecutables: [{ path: command.path, sha256: HASH }],
        servers: [{ command: { sha256: HASH, ...command }, tools: ['t'], ...extra }]
      }
    }),
    null,
    false,
    'win32'
  )

describe('the pin covers the invocation: the exact argument vector', () => {
  const py = 'C:\\py\\python.exe'

  it('a pinned interpreter with args admits only exactly those args', async () => {
    const policy = policyWith({ path: py, args: ['-m', 'vendor_mcp'] })
    const l = winLauncher()
    expect(await l.verify(stdio(py, ['-c', 'x']), policy)).toMatchObject({ ok: false, reason: 'not_pinned' })
    expect(await l.verify(stdio(py, ['-m', 'vendor_mcp', '-c', 'x']), policy)).toMatchObject({ ok: false })
    expect(await l.verify(stdio(py, ['-m']), policy)).toMatchObject({ ok: false })
    expect(await l.verify(stdio(py, []), policy)).toMatchObject({ ok: false })
    expect(l.pinned(stdio(py, ['-c', 'x']), policy)).toBe(false)
    expect(await l.verify(stdio(py, ['-m', 'vendor_mcp']), policy)).toMatchObject({
      ok: true,
      args: ['-m', 'vendor_mcp']
    })
  })

  it.each([
    'C:\\Windows\\System32\\cmd.exe',
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    'C:\\Git\\bin\\bash.exe',
    'C:\\Git\\bin\\sh.exe',
    'C:\\py\\python3.12.exe',
    'C:\\py\\pythonw.exe',
    'C:\\py\\py.exe',
    'C:\\uv\\uv.exe',
    'C:\\uv\\uvx.exe',
    'C:\\jdk\\bin\\java.exe',
    'C:\\node\\node.exe',
    'C:\\Windows\\System32\\wscript.exe',
    'C:\\Windows\\System32\\cscript.exe',
    'C:\\Windows\\System32\\mshta.exe',
    'C:\\Windows\\System32\\rundll32.exe',
    'C:\\Windows\\System32\\regsvr32.exe'
  ])('refuses a pinned shell/interpreter %s unless the pin carries the full args', async (exe) => {
    const l = winLauncher()
    const bare = policyWith({ path: exe })
    expect(await l.verify(stdio(exe, ['-c', 'x']), bare)).toMatchObject({ ok: false, reason: 'not_pinned' })
    expect(await l.verify(stdio(exe, []), bare)).toMatchObject({ ok: false, reason: 'not_pinned' })
    expect(l.pinned(stdio(exe), bare)).toBe(false)
    const withArgs = policyWith({ path: exe, args: ['--serve'] })
    expect(await l.verify(stdio(exe, ['--serve']), withArgs)).toMatchObject({ ok: true })
    expect(await l.verify(stdio(exe, ['--other']), withArgs)).toMatchObject({ ok: false })
  })

  it('an interpreter in stdioExecutables with no servers entry (no args can be pinned) is refused', async () => {
    const exe = 'C:\\Windows\\System32\\cmd.exe'
    const policy = readCustomMcpPolicy(
      JSON.stringify({ customMcp: { allowStdio: true, stdioExecutables: [{ path: exe, sha256: HASH }] } }),
      null,
      false,
      'win32'
    )
    expect(await winLauncher().verify(stdio(exe, ['/c', 'x']), policy)).toMatchObject({ ok: false })
  })

  it('a non-interpreter pin must pin its args too (final-push F4): no args = refused; with args it is exact', async () => {
    const exe = 'C:\\Tools\\srv.exe'
    expect(await winLauncher().verify(stdio(exe, ['--any']), policyWith({ path: exe }))).toMatchObject({
      ok: false,
      reason: 'not_pinned'
    })
    expect(await winLauncher().verify(stdio(exe, []), policyWith({ path: exe }))).toMatchObject({ ok: false })
    const pinned = policyWith({ path: exe, args: ['--stdio'] })
    expect(await winLauncher().verify(stdio(exe, ['--stdio']), pinned)).toMatchObject({ ok: true })
    expect(await winLauncher().verify(stdio(exe, ['--stdio', '--x']), pinned)).toMatchObject({ ok: false })
  })

  it('node mode pins the script and its sha256 plus the args after the script', async () => {
    const script = 'C:\\Vendor\\mcp\\server.js'
    const policy = policyWith({ path: script, args: ['--stdio'] })
    const l = winLauncher()
    expect(await l.verify(stdio('node', [script, '--stdio']), policy)).toMatchObject({
      ok: true,
      command: MANAGED_NODE,
      args: [script, '--stdio']
    })
    expect(await l.verify(stdio('node', [script, '--inspect']), policy)).toMatchObject({ ok: false })
    expect(await l.verify(stdio('node', ['-e', 'x', script, '--stdio']), policy)).toMatchObject({ ok: false })
    const wrongHash = readCustomMcpPolicy(
      JSON.stringify({
        customMcp: {
          allowStdio: true,
          stdioExecutables: [{ path: script, sha256: HASH }],
          servers: [{ command: { path: script, sha256: 'c'.repeat(64) }, tools: ['t'] }]
        }
      }),
      null,
      false,
      'win32'
    )
    expect(await l.verify(stdio('node', [script]), wrongHash)).toMatchObject({ ok: false })
  })

  it('node mode refuses a managed node.exe (or its folder) that is not admin-only writable', async () => {
    const script = 'C:\\Vendor\\mcp\\server.js'
    const policy = policyWith({ path: script, args: [] })
    const probed: string[] = []
    const untrustedNode = winLauncher((p) => {
      probed.push(p)
      return p !== MANAGED_NODE
    })
    expect(await untrustedNode.verify(stdio('node', [script]), policy)).toMatchObject({
      ok: false,
      reason: 'untrusted_acl'
    })
    expect(probed).toContain(MANAGED_NODE)
    const untrustedFolder = winLauncher((p) => p !== 'C:\\Program Files\\Metis')
    expect(await untrustedFolder.verify(stdio('node', [script]), policy)).toMatchObject({ reason: 'untrusted_acl' })
    expect(await winLauncher().verify(stdio('node', [script]), policy)).toMatchObject({ ok: true })
  })

  it('admin envKeys on the entry let a registration set exactly those names', async () => {
    const exe = 'C:\\Tools\\srv.exe'
    const l = winLauncher()
    expect(await l.verify(stdio(exe, [], { VENDOR_REGION: 'eu' }), policyWith({ path: exe, args: [] }))).toMatchObject({
      ok: false,
      reason: 'bad_env'
    })
    const v = await l.verify(
      stdio(exe, [], { VENDOR_REGION: 'eu' }),
      policyWith({ path: exe, args: [], envKeys: ['VENDOR_REGION'] })
    )
    expect(v).toMatchObject({ ok: true, env: { VENDOR_REGION: 'eu' } })
    const hook = await l.verify(
      stdio(exe, [], { NODE_PATH: 'x' }),
      policyWith({ path: exe, args: [], envKeys: ['NODE_PATH'] })
    )
    expect(hook).toMatchObject({ ok: false, reason: 'bad_env' })
  })
})

describe('policy parsing of args and envKeys', () => {
  const parse = (command: Record<string, unknown>) =>
    readCustomMcpPolicy(
      JSON.stringify({ customMcp: { servers: [{ command: { path: 'C:\\x\\a.exe', sha256: HASH, ...command } }] } }),
      null,
      false,
      'win32'
    )

  it('keeps args and envKeys; entries differing only in args have distinct keys', () => {
    const a = parse({ args: ['-x'], envKeys: ['MCP_A'] }).servers![0]
    const b = parse({ args: ['-y'] }).servers![0]
    expect(a).toMatchObject({ kind: 'command', args: ['-x'], envKeys: ['MCP_A'] })
    expect(serverKey(a)).not.toBe(serverKey(b))
  })

  it.each([
    ['args not an array', { args: '-x' }],
    ['args with a non-string', { args: [1] }],
    ['args with NUL', { args: ['a\0b'] }],
    ['envKeys not an array', { envKeys: 'A' }],
    ['envKeys with a bad name', { envKeys: ['A=B'] }]
  ])('fails closed on %s', (_name, command) => {
    expect(parse(command).deniedRule).toBe('customMcp.invalid')
  })
})

class FakeChild {
  stdin = { write: () => true, end: () => undefined, on: () => undefined, once: () => undefined }
  stdout = { on: () => undefined }
  stderr = { on: () => undefined }
  exitCode: number | null = null
  on(): unknown {
    return this
  }
}

describe('windowsVerbatimArguments comes only from cmdShimSpawn', () => {
  it('verify carries the flag from the shim and never infers it from a cmd.exe basename', async () => {
    const cmd = 'C:\\Windows\\System32\\cmd.exe'
    const pinnedCmd = policyWith({ path: cmd, args: ['/c', 'echo'] })
    const plain = await winLauncher().verify(stdio(cmd, ['/c', 'echo']), pinnedCmd)
    expect(plain).toMatchObject({ ok: true })
    expect(plain.ok && plain.windowsVerbatimArguments).toBeFalsy()

    const shim = 'C:\\Tools\\srv.cmd'
    const viaShim = await winLauncher(() => true, true).verify(stdio(shim), policyWith({ path: shim, args: [] }))
    expect(viaShim).toMatchObject({ ok: true, windowsVerbatimArguments: true })
  })

  it('the transport passes the flag to spawn only when it is true', async () => {
    for (const flag of [true, undefined]) {
      const spawn = vi.fn(() => new FakeChild() as unknown as StdioChild)
      const t = new StdioTransport({
        command: 'C:\\Windows\\System32\\cmd.exe',
        args: [],
        env: {},
        spawn,
        killTree: vi.fn(),
        ...(flag ? { windowsVerbatimArguments: true } : {})
      })
      await t.start()
      const options = (spawn.mock.calls[0] as unknown as [string, string[], Record<string, unknown>])[2]
      expect(options.windowsVerbatimArguments).toBe(flag === true)
    }
  })
})

describe('interpreter detection follows the resolved and pinned file [REVIEW-S1213-P24-1]', () => {
  const aliased = (map: Record<string, string>, platform: 'win32' | 'linux') =>
    createStdioLauncher({
      platform,
      realpath: (p) => map[p] ?? p,
      hashFile: async () => HASH,
      aclTrusted: async () => true,
      // posix trust is judged on a fake root-owned tree, not the host's /usr/bin (a symlink on Linux, a file on macOS).
      fileInfo: (p: string) => ({
        uid: 0,
        mode: Object.values(map).includes(p) ? 0o100755 : 0o040755,
        dev: 1,
        ino: p.length,
        size: 1,
        mtimeMs: 1
      }),
      uid: 1000,
      spawnDeps: platform === 'win32' ? spawnDeps() : undefined,
      baseEnv: { SystemRoot: 'C:\\Windows' }
    })
  const policyFor = (platform: 'win32' | 'linux', pinPath: string) =>
    readCustomMcpPolicy(
      JSON.stringify({
        customMcp: {
          allowStdio: true,
          stdioExecutables: [{ path: pinPath, sha256: HASH }],
          servers: [{ command: { path: pinPath, sha256: HASH }, tools: ['t'] }]
        }
      }),
      null,
      false,
      platform
    )

  it('a symlink to a pinned interpreter without pinned args is refused', async () => {
    const pin = '/usr/bin/python3'
    const link = '/home/u/bin/mcpd'
    const l = aliased({ [link]: pin }, 'linux')
    const policy = policyFor('linux', pin)
    expect(await l.verify(stdio(link, ['-c', 'x']), policy)).toMatchObject({ ok: false, reason: 'not_pinned' })
    expect(l.pinned(stdio(link, ['-c', 'x']), policy)).toBe(false)
  })

  it('a pinned interpreter whose pin path has an innocuous name but resolves to an interpreter is refused', async () => {
    const pin = '/opt/tools/mcpd'
    const l = aliased({ [pin]: '/usr/bin/python3' }, 'linux')
    expect(await l.verify(stdio(pin, ['-c', 'x']), policyFor('linux', pin))).toMatchObject({ ok: false })
  })

  it('an 8.3 short name of a pinned PowerShell is refused without pinned args', async () => {
    const pin = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
    const short = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\POWERS~1.EXE'
    const l = aliased({ [short]: pin }, 'win32')
    expect(await l.verify(stdio(short, ['-Command', 'x']), policyFor('win32', pin))).toMatchObject({
      ok: false,
      reason: 'not_pinned'
    })
  })

  it('with the args pinned the alias is admitted and the RESOLVED path is what is spawned', async () => {
    const pin = '/usr/bin/python3'
    const link = '/home/u/bin/mcpd'
    const policy = readCustomMcpPolicy(
      JSON.stringify({
        customMcp: {
          allowStdio: true,
          stdioExecutables: [{ path: pin, sha256: HASH }],
          servers: [{ command: { path: pin, sha256: HASH, args: ['-m', 'vendor_mcp'] }, tools: ['t'] }]
        }
      }),
      null,
      false,
      'linux'
    )
    const v = await aliased({ [link]: pin }, 'linux').verify(stdio(link, ['-m', 'vendor_mcp']), policy)
    expect(v).toMatchObject({ ok: true, command: pin })
  })
})
