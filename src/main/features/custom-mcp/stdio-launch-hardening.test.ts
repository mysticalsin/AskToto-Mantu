import { describe, expect, it, vi } from 'vitest'
import type { CustomMcpTransport } from '@shared/custom-mcp'
import { readCustomMcpPolicy } from './policy'
import { createStdioLauncher, type StdioLaunchDeps } from './stdio-launch'
import type { FileInfo } from './stdio-posix-trust'
import { createWire } from './wire'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  shell: { openPath: vi.fn() }
}))

const HASH = 'a'.repeat(64)
const ME = 501
const stdio = (executable: string, args: string[] = []): Extract<CustomMcpTransport, { kind: 'stdio' }> => ({
  kind: 'stdio',
  executable,
  args,
  env: {}
})
const policyFor = (customMcp: Record<string, unknown>, platform: NodeJS.Platform = 'darwin') =>
  readCustomMcpPolicy(JSON.stringify({ customMcp }), null, false, platform)
const pinOnly = (path: string) => ({ allowStdio: true, stdioExecutables: [{ path, sha256: HASH }] })
const pinWithServer = (path: string, args?: string[]) => ({
  allowStdio: true,
  stdioExecutables: [{ path, sha256: HASH }],
  servers: [{ command: { path, sha256: HASH, ...(args ? { args } : {}) }, tools: ['t'] }]
})

const REG = 0o100000
const DIR = 0o040000

/** A fake posix filesystem: the file, every folder above it, and per-path overrides. */
function tree(file: string, over: Record<string, Partial<FileInfo>> = {}) {
  const entries = new Map<string, FileInfo>()
  const base = { uid: 0, dev: 1, ino: 1, size: 10, mtimeMs: 1 }
  entries.set(file, { ...base, mode: REG | 0o755 })
  let d = file
  for (;;) {
    const up = d.replace(/\/[^/]*$/, '') || '/'
    entries.set(up, { ...base, mode: DIR | 0o755 })
    if (up === '/') break
    d = up
  }
  for (const [p, o] of Object.entries(over)) entries.set(p, { ...base, mode: REG | 0o644, ...entries.get(p), ...o })
  return (p: string): FileInfo => {
    const e = entries.get(p)
    if (!e) throw new Error('ENOENT')
    return e
  }
}

const posix = (fileInfo: StdioLaunchDeps['fileInfo'], over: Partial<StdioLaunchDeps> = {}): StdioLaunchDeps => ({
  platform: 'darwin',
  realpath: (p) => p,
  hashFile: async () => HASH,
  baseEnv: { HOME: '/home/fake' },
  uid: ME,
  fileInfo,
  listChildren: async () => [],
  ...over
})

const FILE = '/opt/srv/server'

describe('F2 posix: owner and write permissions of the pinned file and every folder above it', () => {
  const run = (fileInfo: StdioLaunchDeps['fileInfo'], over: Partial<StdioLaunchDeps> = {}) =>
    createStdioLauncher(posix(fileInfo, over)).verify(stdio(FILE), policyFor(pinOnly(FILE)))

  it('accepts a root-owned file in root-owned, non-writable folders (control)', async () => {
    expect(await run(tree(FILE))).toMatchObject({ ok: true, command: FILE })
  })

  it('accepts a file owned by the current user', async () => {
    expect(await run(tree(FILE, { [FILE]: { uid: ME }, '/opt/srv': { uid: ME } }))).toMatchObject({ ok: true })
  })

  it.each([
    ['file group-writable', { [FILE]: { mode: REG | 0o775 } }],
    ['file world-writable', { [FILE]: { mode: REG | 0o757 } }],
    ['folder group-writable', { '/opt/srv': { mode: DIR | 0o775 } }],
    ['folder world-writable', { '/opt/srv': { mode: DIR | 0o777 } }],
    ['file owned by another user', { [FILE]: { uid: 502 } }],
    ['folder owned by another user', { '/opt/srv': { uid: 502 } }],
    ['ancestor world-writable', { '/opt': { mode: DIR | 0o777 } }],
    ['ancestor group-writable and not root-owned', { '/opt': { uid: ME, mode: DIR | 0o775 } }],
    ['ancestor owned by another user', { '/opt': { uid: 502 } }],
    ['target is not a regular file', { [FILE]: { mode: DIR | 0o755 } }]
  ] as Array<[string, Record<string, Partial<FileInfo>>]>)('refuses: %s', async (_n, over) => {
    expect(await run(tree(FILE, over))).toMatchObject({
      ok: false,
      rule: 'customMcp.stdioUntrustedAcl',
      reason: 'untrusted_acl'
    })
  })

  it('accepts a root-owned group-writable ancestor (admin group, as /Applications)', async () => {
    expect(await run(tree(FILE, { '/opt': { mode: DIR | 0o775 } }))).toMatchObject({ ok: true })
  })

  it('fails closed when the stat is unavailable and never hashes', async () => {
    const hashFile = vi.fn(async () => HASH)
    const v = await run(
      () => {
        throw new Error('EACCES')
      },
      { hashFile }
    )
    expect(v).toMatchObject({ ok: false, reason: 'untrusted_acl' })
    expect(hashFile).not.toHaveBeenCalled()
  })

  it('refuses a file swapped between the hash and the spawn (identity changed while hashing)', async () => {
    for (const change of [{ ino: 2 }, { dev: 9 }, { size: 11 }, { mtimeMs: 2 }] as Array<Partial<FileInfo>>) {
      let hashed = false
      const stat = tree(FILE)
      const fileInfo = (p: string): FileInfo => (p === FILE && hashed ? { ...stat(p), ...change } : stat(p))
      const v = await run(fileInfo, {
        hashFile: async () => {
          hashed = true
          return HASH
        }
      })
      expect(v).toMatchObject({ ok: false, reason: 'hash_mismatch' })
    }
  })

  it('refuses when the permissions turn writable while the file is being hashed', async () => {
    let hashed = false
    const stat = tree(FILE)
    const fileInfo = (p: string): FileInfo => (p === '/opt/srv' && hashed ? { ...stat(p), mode: DIR | 0o777 } : stat(p))
    const v = await run(fileInfo, {
      hashFile: async () => {
        hashed = true
        return HASH
      }
    })
    expect(v).toMatchObject({ ok: false, reason: 'untrusted_acl' })
  })

  it('stats the resolved real path, not the typed alias', async () => {
    const seen: string[] = []
    const stat = tree(FILE)
    const v = await createStdioLauncher(
      posix(
        (p) => {
          seen.push(p)
          return stat(p)
        },
        { realpath: (p) => (p === '/home/u/alias' ? FILE : p) }
      )
    ).verify(stdio('/home/u/alias'), policyFor(pinOnly(FILE)))
    expect(v).toMatchObject({ ok: true, command: FILE })
    expect(seen).toContain(FILE)
    expect(seen).not.toContain('/home/u/alias')
  })
})

describe('F2 node mode: unpinned require dependencies', () => {
  const SCRIPT = '/opt/srv/app/server.mjs'
  const managed = { node: '/opt/managed/node' }
  const spawnDeps = {
    platform: 'darwin' as const,
    cmdShimSpawn: (b: string, a: string[]) => ({ command: b, args: a }),
    resolveManagedNode: () => managed
  }
  const stat = (extra: Record<string, Partial<FileInfo>> = {}) => {
    const own = (managedSide: boolean) =>
      Object.fromEntries(Object.entries(extra).filter(([p]) => p.startsWith('/opt/managed') === managedSide))
    const t = tree(SCRIPT, own(false))
    const m = tree(managed.node, own(true))
    return (p: string): FileInfo => (p.startsWith('/opt/managed') ? m(p) : t(p))
  }
  const verify = (over: Partial<StdioLaunchDeps>, fileInfo = stat()) =>
    createStdioLauncher(posix(fileInfo, { spawnDeps, ...over })).verify(
      stdio('node', [SCRIPT]),
      policyFor(pinOnly(SCRIPT))
    )

  it('accepts when the script folder tree is trusted', async () => {
    const listChildren = async (d: string) =>
      d === '/opt/srv/app'
        ? [
            { name: 'lib', dir: true },
            { name: 'dep.mjs', dir: false }
          ]
        : []
    const t = stat({
      '/opt/srv/app/lib': { mode: DIR | 0o755 },
      '/opt/srv/app/dep.mjs': { mode: REG | 0o644 }
    })
    expect(await verify({ listChildren }, t)).toMatchObject({ ok: true })
  })

  it('refuses a writable dependency file or folder next to the pinned script', async () => {
    const listChildren = async (d: string) =>
      d === '/opt/srv/app'
        ? [
            { name: 'lib', dir: true },
            { name: 'dep.mjs', dir: false }
          ]
        : []
    for (const bad of [
      { '/opt/srv/app/dep.mjs': { mode: REG | 0o666 } },
      { '/opt/srv/app/lib': { mode: DIR | 0o777 } },
      { '/opt/srv/app/dep.mjs': { uid: 502 } }
    ]) {
      const base = {
        '/opt/srv/app/lib': { mode: DIR | 0o755 },
        '/opt/srv/app/dep.mjs': { mode: REG | 0o644 }
      }
      const t = stat({ ...base, ...bad })
      expect(await verify({ listChildren }, t)).toMatchObject({ ok: false, reason: 'untrusted_acl' })
    }
  })

  it('refuses a symlink or an unreadable folder inside the script tree', async () => {
    const listChildren = async (): Promise<never> => {
      throw new Error('symlink')
    }
    expect(await verify({ listChildren })).toMatchObject({ ok: false, reason: 'untrusted_acl' })
  })

  it('refuses a tree too large to verify (the admin must pin a smaller bundle)', async () => {
    const listChildren = async () => Array.from({ length: 2500 }, (_, i) => ({ name: `f${i}`, dir: false }))
    expect(await verify({ listChildren })).toMatchObject({ ok: false, reason: 'untrusted_acl' })
  })

  it('also requires the managed node and its folder to be trusted on posix', async () => {
    const t = stat({ '/opt/managed': { mode: DIR | 0o777 } })
    expect(await verify({}, t)).toMatchObject({ ok: false, reason: 'untrusted_acl' })
  })

  it('win32: every folder inside the script folder must be admin-only writable', async () => {
    const script = 'C:\\Vendor\\mcp\\server.js'
    const probed: string[] = []
    const win = (acl: (p: string) => boolean) =>
      createStdioLauncher({
        platform: 'win32',
        realpath: (p) => p,
        hashFile: async () => HASH,
        baseEnv: { SystemRoot: 'C:\\Windows' },
        aclTrusted: async (p) => {
          probed.push(p)
          return acl(p)
        },
        listChildren: async (d) => (d === 'C:\\Vendor\\mcp' ? [{ name: 'node_modules', dir: true }] : []),
        spawnDeps: {
          platform: 'win32',
          cmdShimSpawn: (b, a) => ({ command: b, args: a }),
          resolveManagedNode: () => ({ node: 'C:\\Program Files\\Metis\\node.exe' })
        }
      })
    const policy = policyFor(pinOnly(script), 'win32')
    expect(await win(() => true).verify(stdio('node', [script]), policy)).toMatchObject({ ok: true })
    expect(probed).toContain('C:\\Vendor\\mcp\\node_modules')
    const bad = await win((p) => !p.endsWith('node_modules')).verify(stdio('node', [script]), policy)
    expect(bad).toMatchObject({ ok: false, reason: 'untrusted_acl' })
  })
})

describe('F3: child working directory and Windows exe search', () => {
  it('posix: cwd is the verified folder of the real pinned file (alias resolved)', async () => {
    const v = await createStdioLauncher(
      posix(tree(FILE), { realpath: (p) => (p === '/home/u/alias' ? FILE : p) })
    ).verify(stdio('/home/u/alias'), policyFor(pinOnly(FILE)))
    expect(v).toMatchObject({ ok: true, cwd: '/opt/srv' })
  })

  it('node mode: cwd is the folder of the pinned script', async () => {
    const script = '/opt/srv/app/server.mjs'
    const t = tree(script)
    const m = tree('/opt/managed/node')
    const v = await createStdioLauncher(
      posix((p) => (p.startsWith('/opt/managed') ? m(p) : t(p)), {
        spawnDeps: {
          platform: 'darwin',
          cmdShimSpawn: (b, a) => ({ command: b, args: a }),
          resolveManagedNode: () => ({ node: '/opt/managed/node' })
        }
      })
    ).verify(stdio('node', [script]), policyFor(pinOnly(script)))
    expect(v).toMatchObject({ ok: true, cwd: '/opt/srv/app' })
  })

  it('win32: cwd is the ACL-verified folder and the child env sets NoDefaultCurrentDirectoryInExePath=1', async () => {
    const exe = 'C:\\Tools\\Server.exe'
    const v = await createStdioLauncher({
      platform: 'win32',
      realpath: (p) => p,
      hashFile: async () => HASH,
      aclTrusted: async () => true,
      baseEnv: { SystemRoot: 'C:\\Windows' },
      spawnDeps: {
        platform: 'win32',
        cmdShimSpawn: (b, a) => ({ command: b, args: a }),
        resolveManagedNode: () => null
      }
    }).verify(stdio(exe), policyFor(pinOnly(exe), 'win32'))
    expect(v).toMatchObject({ ok: true, cwd: 'C:\\Tools', env: { NoDefaultCurrentDirectoryInExePath: '1' } })
  })

  it('posix env does not carry the Windows-only flag', async () => {
    const v = await createStdioLauncher(posix(tree(FILE))).verify(stdio(FILE), policyFor(pinOnly(FILE)))
    expect(v.ok && v.env.NoDefaultCurrentDirectoryInExePath).toBeUndefined()
  })

  it('the wire hands the prepared cwd to spawn', async () => {
    const spawn = vi.fn(() => {
      throw new Error('stop')
    })
    const wire = createWire({ stdio: { spawn: spawn as never, killTree: vi.fn(), graceMs: 5 } })
    const prepare = async () => ({ command: FILE, args: [], env: {}, cwd: '/opt/srv' })
    await wire.listTools({ url: '', headers: {}, guard: () => null, stdio: { prepare } }).catch(() => undefined)
    const opts = (spawn.mock.calls[0] as unknown as [string, string[], { cwd?: string }])[2]
    expect(opts.cwd).toBe('/opt/srv')
  })
})

describe('F4: interpreter and npx rules follow the resolved file, and unpinned args mean refusal', () => {
  const ALIAS = '/home/u/notpython'
  const REAL = '/usr/bin/python3'
  const alias = (p: string): string => (p === ALIAS ? REAL : p)
  const launcher = () => createStdioLauncher(posix(tree(REAL), { realpath: alias }))

  it('a user symlink to a pinned interpreter is still an interpreter (no pinned args = refused)', async () => {
    const l = launcher()
    for (const policy of [policyFor(pinOnly(REAL)), policyFor(pinWithServer(REAL))]) {
      expect(await l.verify(stdio(ALIAS, ['-c', 'import os']), policy)).toMatchObject({
        ok: false,
        reason: 'not_pinned'
      })
      expect(l.pinned(stdio(ALIAS, ['-c', 'x']), policy)).toBe(false)
    }
  })

  it('the same alias passes only with the full args pinned', async () => {
    const l = launcher()
    const policy = policyFor(pinWithServer(REAL, ['-m', 'vendor_mcp']))
    expect(await l.verify(stdio(ALIAS, ['-m', 'vendor_mcp']), policy)).toMatchObject({ ok: true, command: REAL })
    expect(await l.verify(stdio(ALIAS, ['-c', 'x']), policy)).toMatchObject({ ok: false })
  })

  it('an alias pin whose target is an interpreter is refused too', async () => {
    const l = createStdioLauncher(posix(tree(REAL), { realpath: alias }))
    const policy = policyFor(pinWithServer(ALIAS))
    expect(await l.verify(stdio(REAL, ['-c', 'x']), policy)).toMatchObject({ ok: false })
  })

  it('a symlink to npx is refused by its resolved name', async () => {
    const real = '/usr/local/lib/node_modules/npm/bin/npx'
    const l = createStdioLauncher(posix(tree(real), { realpath: (p) => (p === '/home/u/tool' ? real : p) }))
    const v = await l.verify(stdio('/home/u/tool'), policyFor(pinOnly(real)))
    expect(v).toMatchObject({ ok: false })
    expect(l.pinned(stdio('/home/u/tool'), policyFor(pinOnly(real)))).toBe(false)
  })

  it.each([
    'env',
    'osascript',
    'git',
    'awk',
    'gawk',
    'npm',
    'pnpm',
    'yarn',
    'bunx',
    'node',
    'python3'
  ])('interpreter %s needs its arguments pinned', async (name) => {
    const exe = `/usr/bin/${name}`
    const l = createStdioLauncher(posix(tree(exe)))
    expect(await l.verify(stdio(exe, ['x']), policyFor(pinOnly(exe)))).toMatchObject({ ok: false })
    expect(await l.verify(stdio(exe, ['x']), policyFor(pinWithServer(exe)))).toMatchObject({ ok: false })
    expect(await l.verify(stdio(exe, ['x']), policyFor(pinWithServer(exe, ['x'])))).toMatchObject({ ok: true })
  })

  describe('node mode', () => {
    const managed = '/opt/managed/node'
    const deps = (script: string) => {
      const t = tree(script)
      const m = tree(managed)
      return posix((p) => (p.startsWith('/opt/managed') ? m(p) : t(p)), {
        spawnDeps: {
          platform: 'darwin',
          cmdShimSpawn: (b, a) => ({ command: b, args: a }),
          resolveManagedNode: () => ({ node: managed })
        }
      })
    }

    it('refuses npx-cli.js as the script even with pinned args', async () => {
      const script = '/opt/srv/npx-cli.js'
      const l = createStdioLauncher(deps(script))
      expect(await l.verify(stdio('node', [script, 'pkg']), policyFor(pinWithServer(script, ['pkg'])))).toMatchObject({
        ok: false
      })
      expect(l.pinned(stdio('node', [script, 'pkg']), policyFor(pinWithServer(script, ['pkg'])))).toBe(false)
    })

    it('npm-cli.js is a package runner: it needs pinned args', async () => {
      const script = '/opt/srv/npm-cli.js'
      const l = createStdioLauncher(deps(script))
      expect(await l.verify(stdio('node', [script, 'exec']), policyFor(pinWithServer(script)))).toMatchObject({
        ok: false
      })
      expect(await l.verify(stdio('node', [script, 'exec']), policyFor(pinWithServer(script, ['exec'])))).toMatchObject(
        {
          ok: true
        }
      )
    })

    it('an ordinary script with a pin-only entry (no server list) still launches', async () => {
      const script = '/opt/srv/server.mjs'
      const l = createStdioLauncher(deps(script))
      expect(await l.verify(stdio('node', [script, '--x']), policyFor(pinOnly(script)))).toMatchObject({ ok: true })
    })
  })

  describe('F4 (final-push): a listed non-interpreter server must pin its arguments too', () => {
    it('refuses a plain executable whose list entry pins no args, whatever the renderer passes', async () => {
      const l = createStdioLauncher(posix(tree(FILE)))
      const policy = policyFor(pinWithServer(FILE))
      expect(await l.verify(stdio(FILE, ['--anything']), policy)).toMatchObject({ ok: false, reason: 'not_pinned' })
      expect(l.pinned(stdio(FILE, ['--anything']), policy)).toBe(false)
    })

    it('admits it with the exact args pinned, an empty pinned list means "no arguments"', async () => {
      const l = createStdioLauncher(posix(tree(FILE)))
      expect(await l.verify(stdio(FILE, ['--ok']), policyFor(pinWithServer(FILE, ['--ok'])))).toMatchObject({
        ok: true
      })
      expect(await l.verify(stdio(FILE, []), policyFor(pinWithServer(FILE, [])))).toMatchObject({ ok: true })
      expect(await l.verify(stdio(FILE, ['--evil']), policyFor(pinWithServer(FILE, [])))).toMatchObject({ ok: false })
    })

    it('node mode: a listed ordinary script without pinned args is refused', async () => {
      const script = '/opt/srv/server.mjs'
      const t = tree(script)
      const m = tree('/opt/managed/node')
      const l = createStdioLauncher(
        posix((p) => (p.startsWith('/opt/managed') ? m(p) : t(p)), {
          spawnDeps: {
            platform: 'darwin',
            cmdShimSpawn: (b, a) => ({ command: b, args: a }),
            resolveManagedNode: () => ({ node: '/opt/managed/node' })
          }
        })
      )
      expect(await l.verify(stdio('node', [script, '--x']), policyFor(pinWithServer(script)))).toMatchObject({
        ok: false
      })
    })
  })
})
