import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  shell: { openPath: vi.fn() }
}))

import { cmdShimSpawn, killWindowsProcessTree } from '../../cli'
import { resolveManagedNode } from '../../managed-node'
import { buildSpawn, defaultSpawnDeps, killTree, normalizeExecPath, samePinnedPath, WinSpawnError } from './win-spawn'

// Windows cases here run on any host through the injected `platform` seam and path.win32.
const W = { platform: 'win32' as const }

describe('normalizeExecPath (win32 seam)', () => {
  it('uppercases the drive letter and normalises separators', () => {
    expect(normalizeExecPath('c:/Tools//srv/server.exe', W)).toBe('C:\\Tools\\srv\\server.exe')
  })

  it.each([
    ['relative', 'tools\\server.exe'],
    ['drive-relative', 'C:server.exe'],
    ['rooted without drive', '\\tools\\server.exe'],
    ['dot-dot', 'C:\\tools\\..\\Windows\\x.exe'],
    ['dot-dot forward', 'C:/tools/../x.exe'],
    ['unc', '\\\\host\\share\\x.exe'],
    ['unc forward', '//host/share/x.exe'],
    ['device ?', '\\\\?\\C:\\tools\\x.exe'],
    ['device .', '\\\\.\\pipe\\x'],
    ['device forward', '//?/C:/x.exe'],
    ['stream name', 'C:\\tools\\x.exe:evil'],
    ['stream in dir', 'C:\\tools:s\\x.exe'],
    ['trailing dot', 'C:\\tools\\x.exe.'],
    ['trailing space', 'C:\\tools\\x.exe '],
    ['trailing dot dir', 'C:\\tools.\\x.exe'],
    ['bare name', 'server.exe'],
    ['bare node', 'node'],
    ['wildcard', 'C:\\tools\\*.exe'],
    ['NUL', 'C:\\tools\\x\0.exe'],
    ['empty', '']
  ])('refuses %s', (_n, p) => {
    expect(() => normalizeExecPath(p, W)).toThrow(WinSpawnError)
  })

  it('allows UNC only when policy allows it', () => {
    expect(normalizeExecPath('\\\\host\\share\\x.exe', { ...W, allowUnc: true })).toBe('\\\\host\\share\\x.exe')
    expect(() => normalizeExecPath('\\\\?\\UNC\\host\\share\\x.exe', { ...W, allowUnc: true })).toThrow(WinSpawnError)
  })

  it('posix: absolute only, no .. and no bare names', () => {
    const P = { platform: 'darwin' as const }
    expect(normalizeExecPath('/opt/srv//bin/x', P)).toBe('/opt/srv/bin/x')
    expect(() => normalizeExecPath('bin/x', P)).toThrow(WinSpawnError)
    expect(() => normalizeExecPath('/opt/../x', P)).toThrow(WinSpawnError)
    expect(() => normalizeExecPath('x', P)).toThrow(WinSpawnError)
  })
})

describe('samePinnedPath', () => {
  const rp = (m: Record<string, string>) => (p: string) => m[p] ?? p
  it('compares realpath results case-insensitively on win32', () => {
    const realpath = rp({ 'C:\\Link\\x.exe': 'C:\\Real\\X.EXE' })
    expect(samePinnedPath('C:\\Link\\x.exe', 'c:\\real\\x.exe', { ...W, realpath })).toBe(true)
  })
  it('is case-sensitive on posix', () => {
    expect(samePinnedPath('/a/X', '/a/x', { platform: 'linux', realpath: (p) => p })).toBe(false)
    expect(samePinnedPath('/a/x', '/a/x', { platform: 'linux', realpath: (p) => p })).toBe(true)
  })
  it('does not match different files and fails closed when realpath throws', () => {
    expect(samePinnedPath('C:\\a.exe', 'C:\\b.exe', { ...W, realpath: (p) => p })).toBe(false)
    const boom = () => {
      throw new Error('ENOENT')
    }
    expect(samePinnedPath('C:\\a.exe', 'C:\\a.exe', { ...W, realpath: boom })).toBe(false)
  })
})

describe('buildSpawn', () => {
  const deps = {
    platform: 'win32' as const,
    cmdShimSpawn,
    resolveManagedNode: () => ({
      node: 'C:\\App\\node\\node.exe',
      npm: 'C:\\App\\node\\npm.cmd',
      source: 'packaged' as const
    })
  }

  it('sends .exe directly', () => {
    expect(buildSpawn({ command: 'C:\\tools\\srv.EXE', args: ['--a', 'b c'] }, deps)).toEqual({
      command: 'C:\\tools\\srv.EXE',
      args: ['--a', 'b c']
    })
  })

  it('sends .cmd/.bat only through cmdShimSpawn', () => {
    const r = buildSpawn({ command: 'C:\\tools\\srv.cmd', args: ['--a'] }, deps)
    expect(r.windowsVerbatimArguments).toBe(true)
    expect(r.args[0]).toBe('/d')
    expect(r.args[3]).toContain('"C:\\tools\\srv.cmd" "--a"')
    const bat = buildSpawn({ command: 'C:\\tools\\srv.BAT', args: [] }, deps)
    expect(bat.windowsVerbatimArguments).toBe(true)
  })

  it.each([
    '&',
    '|',
    '^',
    '%',
    '<',
    '>',
    '(',
    ')',
    '!',
    '"',
    '\n'
  ])('throws for metacharacter %j in a .cmd argument', (c) => {
    expect(() => buildSpawn({ command: 'C:\\tools\\srv.cmd', args: [`a${c}b`] }, deps)).toThrow()
  })

  it.each(['x.ps1', 'x.vbs', 'x.js', 'x.mjs', 'x.cjs', 'x.wsf', 'x.com', 'x'])('refuses %s', (f) => {
    expect(() => buildSpawn({ command: `C:\\tools\\${f}`, args: [] }, deps)).toThrow(WinSpawnError)
  })

  it('refuses npx in every spelling', () => {
    for (const c of ['npx', 'NPX', 'npx.cmd', 'C:\\Program Files\\nodejs\\npx.cmd', 'C:\\n\\NPX.EXE']) {
      expect(() => buildSpawn({ command: c, args: ['pkg'] }, deps)).toThrow(WinSpawnError)
    }
    expect(() => buildSpawn({ command: '/usr/bin/npx', args: [] }, { ...deps, platform: 'darwin' })).toThrow(
      WinSpawnError
    )
  })

  it('maps bare node to the managed Node and keeps args', () => {
    expect(buildSpawn({ command: 'node', args: ['C:\\srv\\index.js'] }, deps)).toEqual({
      command: 'C:\\App\\node\\node.exe',
      args: ['C:\\srv\\index.js']
    })
  })

  it('refuses node when no managed Node is available (never PATH)', () => {
    expect(() => buildSpawn({ command: 'node', args: [] }, { ...deps, resolveManagedNode: () => null })).toThrow(
      WinSpawnError
    )
  })

  it('refuses non-string and NUL arguments and path tricks', () => {
    expect(() => buildSpawn({ command: 'C:\\t\\a.exe', args: ['a\0'] }, deps)).toThrow(WinSpawnError)
    expect(() => buildSpawn({ command: 'C:\\t\\a.exe', args: [1 as never] }, deps)).toThrow(WinSpawnError)
    expect(() => buildSpawn({ command: 'C:\\t\\a.exe:s', args: [] }, deps)).toThrow(WinSpawnError)
    expect(() => buildSpawn({ command: '\\\\h\\s\\a.exe', args: [] }, deps)).toThrow(WinSpawnError)
  })

  it('posix: direct spawn, scripts and .cmd refused', () => {
    const p = { ...deps, platform: 'darwin' as const }
    expect(buildSpawn({ command: '/opt/srv/bin', args: ['x'] }, p)).toEqual({ command: '/opt/srv/bin', args: ['x'] })
    expect(() => buildSpawn({ command: '/opt/x.sh.ps1', args: [] }, p)).toThrow(WinSpawnError)
    expect(() => buildSpawn({ command: '/opt/x.cmd', args: [] }, p)).toThrow(WinSpawnError)
  })

  it('defaults are the cli.ts / managed-node.ts functions', () => {
    expect(defaultSpawnDeps().cmdShimSpawn).toBe(cmdShimSpawn)
    expect(defaultSpawnDeps().resolveManagedNode).toBe(resolveManagedNode)
  })
})

describe('killTree', () => {
  it('win32 uses killWindowsProcessTree and sends no signal', () => {
    const tree = vi.fn()
    const kill = vi.fn()
    killTree({ pid: 77 }, { platform: 'win32', killWindowsProcessTree: tree, kill, setTimer: vi.fn() })
    expect(tree).toHaveBeenCalledWith(77)
    expect(kill).not.toHaveBeenCalled()
  })

  it('posix signals the process group with SIGTERM then SIGKILL', () => {
    const kill = vi.fn()
    let fire: () => void = () => undefined
    const setTimer = vi.fn((f: () => void) => {
      fire = f
      return { unref: vi.fn() }
    })
    killTree({ pid: 88 }, { platform: 'linux', killWindowsProcessTree: vi.fn(), kill, setTimer })
    expect(kill).toHaveBeenCalledWith(-88, 'SIGTERM')
    expect(kill).toHaveBeenCalledTimes(1)
    fire()
    expect(kill).toHaveBeenLastCalledWith(-88, 'SIGKILL')
  })

  it('posix falls back to the single pid when the group is gone, and swallows ESRCH', () => {
    const kill = vi.fn((pid: number) => {
      if (pid < 0) throw new Error('ESRCH')
    })
    killTree(
      { pid: 5 },
      { platform: 'linux', killWindowsProcessTree: vi.fn(), kill, setTimer: vi.fn(() => ({ unref: vi.fn() })) }
    )
    expect(kill).toHaveBeenCalledWith(5, 'SIGTERM')
  })

  it('does nothing without a pid and the default export is wired to cli.ts', () => {
    const tree = vi.fn()
    killTree({}, { platform: 'win32', killWindowsProcessTree: tree, kill: vi.fn(), setTimer: vi.fn() })
    expect(tree).not.toHaveBeenCalled()
    expect(typeof killWindowsProcessTree).toBe('function')
    expect(typeof killTree).toBe('function')
  })
})
