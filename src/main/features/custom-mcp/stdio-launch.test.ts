import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { CustomMcpTransport } from '@shared/custom-mcp'
import { readCustomMcpPolicy } from './policy'
import { createStdioLauncher, StdioRefusedError, type StdioLaunchDeps } from './stdio-launch'
import type { StdioChild } from './stdio-transport'
import type { WireTarget } from './custom-mcp-service'
import { createWire } from './wire'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  shell: { openPath: vi.fn() }
}))

const HASH = 'a'.repeat(64)
const stdio = (
  executable: string,
  args: string[] = [],
  env: Record<string, string> = {}
): Extract<CustomMcpTransport, { kind: 'stdio' }> => ({
  kind: 'stdio',
  executable,
  args,
  env
})
const policyFor = (customMcp: Record<string, unknown>, platform: NodeJS.Platform = 'darwin') =>
  readCustomMcpPolicy(JSON.stringify({ customMcp }), null, false, platform)

const posixDeps = (over: Partial<StdioLaunchDeps> = {}): StdioLaunchDeps => ({
  platform: 'darwin',
  realpath: (p) => p,
  hashFile: async () => HASH,
  baseEnv: { HOME: '/home/fake' },
  ...over
})
const pinned = (path = '/opt/srv/server') => ({
  allowStdio: true,
  stdioExecutables: [{ path, sha256: HASH }]
})

describe('stdio launcher: pin, ACL and hash verification', () => {
  it('refuses when allowStdio is false', async () => {
    const l = createStdioLauncher(posixDeps())
    const v = await l.verify(stdio('/opt/srv/server'), policyFor({ stdioExecutables: pinned().stdioExecutables }))
    expect(v).toMatchObject({ ok: false, rule: 'customMcp.allowStdio' })
  })

  it('refuses an executable that is not pinned', async () => {
    const l = createStdioLauncher(posixDeps())
    const v = await l.verify(stdio('/opt/srv/other'), policyFor(pinned()))
    expect(v).toMatchObject({ ok: false, rule: 'customMcp.stdioNotPinned', reason: 'not_pinned' })
    expect(l.pinned(stdio('/opt/srv/other'), policyFor(pinned()))).toBe(false)
  })

  it('refuses a pinned path whose streamed sha256 differs', async () => {
    const l = createStdioLauncher(posixDeps({ hashFile: async () => 'b'.repeat(64) }))
    const v = await l.verify(stdio('/opt/srv/server'), policyFor(pinned()))
    expect(v).toMatchObject({ ok: false, rule: 'customMcp.stdioNotPinned', reason: 'hash_mismatch' })
  })

  it('accepts a pinned, matching executable and spawns the realpath with a scrubbed env', async () => {
    const l = createStdioLauncher(posixDeps({ realpath: (p) => (p === '/opt/link' ? '/opt/srv/server' : p) }))
    const v = await l.verify(stdio('/opt/link', ['--x'], { MCP_FOO: 'bar' }), policyFor(pinned('/opt/srv/server')))
    expect(v).toMatchObject({ ok: true, command: '/opt/srv/server', args: ['--x'] })
    if (v.ok) {
      expect(v.env).toMatchObject({ HOME: '/home/fake', MCP_FOO: 'bar', PATH: '/usr/bin:/bin' })
      expect(v.env.NODE_OPTIONS).toBeUndefined()
    }
  })

  it('refuses a registration env carrying a loader hook', async () => {
    const l = createStdioLauncher(posixDeps())
    const v = await l.verify(stdio('/opt/srv/server', [], { LD_PRELOAD: 'x' }), policyFor(pinned()))
    expect(v).toMatchObject({ ok: false, rule: 'customMcp.stdioEnv' })
  })

  it('with an allowlist servers list, needs a matching command entry (same path and hash)', async () => {
    const l = createStdioLauncher(posixDeps())
    const url = { url: 'https://mcp.example.com/mcp' }
    const withoutEntry = policyFor({ ...pinned(), servers: [url] })
    expect(await l.verify(stdio('/opt/srv/server'), withoutEntry)).toMatchObject({ ok: false })
    expect(l.listed(stdio('/opt/srv/server'), withoutEntry)).toEqual({ listed: false })
    const wrongHash = policyFor({
      ...pinned(),
      servers: [{ command: { path: '/opt/srv/server', sha256: 'c'.repeat(64) } }]
    })
    expect(await l.verify(stdio('/opt/srv/server'), wrongHash)).toMatchObject({ ok: false })
    const good = policyFor({
      ...pinned(),
      servers: [{ command: { path: '/opt/srv/server', sha256: HASH }, tools: ['search'] }]
    })
    expect(await l.verify(stdio('/opt/srv/server'), good)).toMatchObject({ ok: true })
    expect(l.listed(stdio('/opt/srv/server'), good)).toMatchObject({ listed: true, entry: { tools: ['search'] } })
  })

  it('one program can serve several approved servers: the arguments say which one', async () => {
    const l = createStdioLauncher(posixDeps())
    const entry = (label: string, path: string, args?: string[]) => ({ label, command: { path, sha256: HASH, args } })
    const shell = '/opt/bin/pwsh'
    const scripts = policyFor({
      ...pinned(shell),
      servers: [
        entry('Open', shell),
        entry('Sales', shell, ['-File', '/s.ps1']),
        entry('Law', shell, ['-File', '/l.ps1'])
      ]
    })
    for (const [label, script] of [
      ['Sales', '/s.ps1'],
      ['Law', '/l.ps1']
    ]) {
      const server = stdio(shell, ['-File', script!])
      expect(await l.verify(server, scripts)).toMatchObject({ ok: true, command: shell, args: ['-File', script] })
      expect(l.listed(server, scripts)).toMatchObject({ listed: true, entry: { label } })
    }
    // Any other call of the shell stays refused, also with an entry that names no arguments.
    for (const args of [[], ['-File'], ['-File', '/other.ps1'], ['-File', '/s.ps1', '-x'], ['/s.ps1', '-File']]) {
      expect(await l.verify(stdio(shell, args), scripts)).toMatchObject({ ok: false, reason: 'not_pinned' })
    }

    // A program that is no interpreter may leave its arguments open; the entry that names them goes first.
    const both = policyFor({
      ...pinned(),
      servers: [entry('Open', '/opt/srv/server'), entry('Sales', '/opt/srv/server', ['--team', 'sales'])]
    })
    expect(l.listed(stdio('/opt/srv/server', ['--team', 'sales']), both)).toMatchObject({ entry: { label: 'Sales' } })
    expect(l.listed(stdio('/opt/srv/server', ['--team', 'law']), both)).toMatchObject({ entry: { label: 'Open' } })
  })

  it('bare node pins the script argument and runs the managed node; npx is refused', async () => {
    const managed = { node: '/app/managed/node' }
    const l = createStdioLauncher(posixDeps({ spawnDeps: spawnDeps('darwin', managed) }))
    const policy = policyFor(pinned('/opt/srv/script.mjs'))
    expect(await l.verify(stdio('node', ['/opt/srv/script.mjs']), policy)).toMatchObject({
      ok: true,
      command: '/app/managed/node'
    })
    expect(await l.verify(stdio('node', ['/opt/srv/other.mjs']), policy)).toMatchObject({ ok: false })
    expect(await l.verify(stdio('node', []), policy)).toMatchObject({ ok: false })
    expect(await l.verify(stdio('/usr/bin/npx'), policyFor(pinned('/usr/bin/npx')))).toMatchObject({ ok: false })
  })
})

function spawnDeps(platform: NodeJS.Platform, managed: { node: string } | null) {
  return {
    platform,
    cmdShimSpawn: (bin: string, args: string[]) => ({ command: 'cmd.exe', args: ['/c', bin, ...args] }),
    resolveManagedNode: () => managed
  }
}

describe('stdio launcher on win32 (injected platform seams)', () => {
  const winPath = 'C:\\Tools\\Server.exe'
  const winDeps = (
    aclTrusted: (p: string) => boolean | Promise<boolean>,
    over: Partial<StdioLaunchDeps> = {}
  ): StdioLaunchDeps => ({
    platform: 'win32',
    realpath: (p) => p,
    hashFile: async () => HASH,
    baseEnv: { SystemRoot: 'C:\\Windows' },
    aclTrusted,
    spawnDeps: spawnDeps('win32', null),
    ...over
  })
  const policy = () => policyFor({ allowStdio: true, stdioExecutables: [{ path: winPath, sha256: HASH }] }, 'win32')

  it('refuses a file writable by non-admins', async () => {
    const l = createStdioLauncher(winDeps((p) => p !== winPath))
    expect(await l.verify(stdio(winPath), policy())).toMatchObject({
      ok: false,
      rule: 'customMcp.stdioUntrustedAcl',
      reason: 'untrusted_acl'
    })
  })

  it('refuses when the parent folder is writable by non-admins', async () => {
    const checked: string[] = []
    const l = createStdioLauncher(
      winDeps((p) => {
        checked.push(p)
        return p !== 'C:\\Tools'
      })
    )
    expect(await l.verify(stdio(winPath), policy())).toMatchObject({ ok: false, rule: 'customMcp.stdioUntrustedAcl' })
    expect(checked).toEqual([winPath, 'C:\\Tools'])
  })

  it('accepts admin-only file and folder, with a case-insensitive pin', async () => {
    const l = createStdioLauncher(winDeps(() => true))
    const v = await l.verify(stdio('c:/tools/server.EXE'), policy())
    expect(v).toMatchObject({ ok: true })
  })

  it('treats an unavailable ACL probe as untrusted (fail closed)', async () => {
    const l = createStdioLauncher(
      winDeps(() => {
        throw new Error('probe failed')
      })
    )
    expect(await l.verify(stdio(winPath), policy())).toMatchObject({ ok: false, rule: 'customMcp.stdioUntrustedAcl' })
  })

  it('awaits an async probe that resolves on a later tick, probing file and folder in parallel', async () => {
    const started: string[] = []
    const settle: Array<() => void> = []
    const l = createStdioLauncher(
      winDeps(
        (p) =>
          new Promise<boolean>((resolve) => {
            started.push(p)
            settle.push(() => resolve(true))
          })
      )
    )
    const pending = l.verify(stdio(winPath), policy())
    await vi.waitFor(() => expect(started).toEqual([winPath, 'C:\\Tools']))
    settle.forEach((s) => s())
    expect(await pending).toMatchObject({ ok: true })
  })

  it('an async probe that is untrusted, rejects or throws synchronously is untrusted_acl (and never spawns)', async () => {
    const trust = (probe: (p: string) => Promise<boolean> | boolean) => createStdioLauncher(winDeps(probe))
    const untrusted = async (p: string) => p !== 'C:\\Tools'
    const rejects = () => Promise.reject(new Error('probe failed'))
    const throws = (): Promise<boolean> => {
      throw new Error('probe failed')
    }
    for (const probe of [untrusted, rejects, throws]) {
      expect(await trust(probe).verify(stdio(winPath), policy())).toMatchObject({
        ok: false,
        reason: 'untrusted_acl'
      })
    }
  })

  it('does not run the ACL probe on posix', async () => {
    const aclTrusted = vi.fn(() => false)
    const l = createStdioLauncher(posixDeps({ aclTrusted }))
    expect(await l.verify(stdio('/opt/srv/server'), policyFor(pinned()))).toMatchObject({ ok: true })
    expect(aclTrusted).not.toHaveBeenCalled()
  })
})

class FakeChild extends EventEmitter implements StdioChild {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  pid = 4242
  exitCode: number | null = null
}

describe('stdio wire selection', () => {
  const target = (prepare: () => Promise<never>, signal?: AbortSignal): WireTarget => ({
    url: '',
    headers: {},
    guard: () => null,
    stdio: { prepare },
    ...(signal ? { signal } : {})
  })
  const ready = async () => ({ command: '/opt/srv/server', args: ['--x'], env: { PATH: '/bin' } }) as never

  it('prepare (the hash check) runs right before every spawn, and a refusal means no spawn', async () => {
    const spawn = vi.fn(() => new FakeChild())
    const wire = createWire({ stdio: { spawn, killTree: vi.fn() } })
    const refuse = async (): Promise<never> => {
      throw new StdioRefusedError('customMcp.stdioNotPinned', 'hash_mismatch')
    }
    await expect(wire.callTool(target(refuse), 'x', {})).rejects.toBeInstanceOf(StdioRefusedError)
    await expect(wire.listTools(target(refuse))).rejects.toBeInstanceOf(StdioRefusedError)
    expect(spawn).not.toHaveBeenCalled()
  })

  it('spawns the prepared command through StdioTransport (no shell, array args, hidden window)', async () => {
    const child = new FakeChild()
    const spawn = vi.fn(() => child)
    const wire = createWire({ stdio: { spawn, killTree: vi.fn(), graceMs: 5 } })
    const ac = new AbortController()
    const p = wire.callTool(target(ready, ac.signal), 'x', {})
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(1))
    const calls = spawn.mock.calls as unknown as Array<[string, string[], Record<string, unknown>]>
    expect(calls[0][0]).toBe('/opt/srv/server')
    expect(calls[0][1]).toEqual(['--x'])
    expect(calls[0][2]).toMatchObject({ shell: false, windowsHide: true, env: { PATH: '/bin' } })
    ac.abort()
    await expect(p).rejects.toBeDefined()
  })

  it('cancelling an in-flight stdio call kills the process tree exactly once', async () => {
    const child = new FakeChild()
    const killTree = vi.fn()
    const wire = createWire({ stdio: { spawn: () => child, killTree, graceMs: 5 } })
    const ac = new AbortController()
    const p = wire.callTool(target(ready, ac.signal), 'x', {})
    child.stdin.on('data', () => undefined)
    await vi.waitFor(() => expect(child.stdin.listenerCount('data')).toBeGreaterThan(0))
    ac.abort()
    await expect(p).rejects.toBeDefined()
    await vi.waitFor(() => expect(killTree).toHaveBeenCalledTimes(1))
    await new Promise((r) => setTimeout(r, 50))
    expect(killTree).toHaveBeenCalledTimes(1)
    expect(killTree).toHaveBeenCalledWith(child)
  })
})
