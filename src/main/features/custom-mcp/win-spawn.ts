/**
 * Spawn-target hardening for custom-MCP stdio servers (CAP-30). Pure functions with an injected
 * platform so the Windows rules are testable on any host.
 *
 * Rules: absolute paths only (no PATH / PATHEXT search), no `..`, no device or stream-name or
 * trailing-dot/space tricks, `.exe` directly, `.cmd`/`.bat` only through cli.ts `cmdShimSpawn`
 * (which rejects cmd.exe metacharacters in arguments), no script hosts, no `npx`, and bare `node`
 * means the managed Node. Nothing here ever uses a shell. Error messages never echo the path value
 * beyond a fixed reason code, because the registration is untrusted input.
 */
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { cmdShimSpawn, killWindowsProcessTree } from '../../cli'
import { resolveManagedNode } from '../../managed-node'

export type WinSpawnReason =
  | 'empty'
  | 'nul'
  | 'not_absolute'
  | 'dot_dot'
  | 'unc'
  | 'device'
  | 'stream'
  | 'trailing_dot_or_space'
  | 'bad_char'
  | 'bare_name'
  | 'npx'
  | 'script_host'
  | 'unsupported_extension'
  | 'no_managed_node'
  | 'bad_argument'

export class WinSpawnError extends Error {
  constructor(readonly reason: WinSpawnReason) {
    super(`stdio spawn refused: ${reason}`)
    this.name = 'WinSpawnError'
  }
}

export interface PathOptions {
  readonly platform?: NodeJS.Platform
  /** Admin policy only. `\\?\` and `\\.\` device paths are refused regardless. */
  readonly allowUnc?: boolean
}

const DRIVE_ROOT = /^[A-Za-z]:\\/
const BAD_WIN_CHARS = /[<>"|?*\u0000-\u001f]/

function checkWinSegments(segments: readonly string[]): void {
  for (const seg of segments) {
    if (seg === '') continue
    if (seg === '..') throw new WinSpawnError('dot_dot')
    if (seg.includes(':')) throw new WinSpawnError('stream')
    if (BAD_WIN_CHARS.test(seg)) throw new WinSpawnError('bad_char')
    if (seg !== '.' && /[. ]$/.test(seg)) throw new WinSpawnError('trailing_dot_or_space')
  }
}

/** Validates and canonicalises an executable path. Throws WinSpawnError; never searches PATH. */
export function normalizeExecPath(input: string, opts: PathOptions = {}): string {
  const platform = opts.platform ?? process.platform
  if (typeof input !== 'string' || input.length === 0) throw new WinSpawnError('empty')
  if (input.includes('\0')) throw new WinSpawnError('nul')

  if (platform !== 'win32') {
    if (!input.startsWith('/')) {
      throw new WinSpawnError(input.includes('/') ? 'not_absolute' : 'bare_name')
    }
    if (input.split('/').includes('..')) throw new WinSpawnError('dot_dot')
    return path.posix.normalize(input)
  }

  const p = input.replace(/\//g, '\\')
  if (p.startsWith('\\\\?\\') || p.startsWith('\\\\.\\')) throw new WinSpawnError('device')
  if (p.startsWith('\\\\')) {
    if (!opts.allowUnc) throw new WinSpawnError('unc')
    const parts = p.slice(2).split('\\')
    if (!parts[0] || !parts[1]) throw new WinSpawnError('not_absolute')
    checkWinSegments(parts)
    return path.win32.normalize(p)
  }
  if (!DRIVE_ROOT.test(p)) {
    throw new WinSpawnError(p.includes('\\') || /^[A-Za-z]:/.test(p) ? 'not_absolute' : 'bare_name')
  }
  checkWinSegments(p.slice(3).split('\\'))
  const n = path.win32.normalize(p)
  return n[0].toUpperCase() + n.slice(1)
}

export interface PinCompareOptions {
  readonly platform?: NodeJS.Platform
  readonly realpath?: (p: string) => string
}

/** True when both paths resolve (symlinks, 8.3 names via realpath) to the same file. Fails closed. */
export function samePinnedPath(a: string, b: string, opts: PinCompareOptions = {}): boolean {
  const platform = opts.platform ?? process.platform
  const realpath = opts.realpath ?? ((p: string) => realpathSync.native(p))
  try {
    const ra = realpath(a)
    const rb = realpath(b)
    if (platform === 'win32') {
      return path.win32.normalize(ra).toLowerCase() === path.win32.normalize(rb).toLowerCase()
    }
    return ra === rb
  } catch {
    return false
  }
}

export interface SpawnSpec {
  readonly command: string
  readonly args: readonly string[]
}

export interface SpawnTarget {
  command: string
  args: string[]
  windowsVerbatimArguments?: boolean
}

export interface SpawnDeps extends PathOptions {
  readonly cmdShimSpawn: (bin: string, args: string[]) => SpawnTarget
  readonly resolveManagedNode: () => { node: string } | null
}

export function defaultSpawnDeps(): SpawnDeps {
  return { cmdShimSpawn, resolveManagedNode }
}

const SCRIPT_HOSTS = new Set([
  '.ps1',
  '.psm1',
  '.vbs',
  '.vbe',
  '.js',
  '.mjs',
  '.cjs',
  '.wsf',
  '.wsh',
  '.jse',
  '.com',
  '.scr',
  '.msi',
  '.lnk'
])

function baseNameLower(p: string): string {
  return (p.split(/[\\/]/).pop() ?? '').toLowerCase()
}

/** Turns a registration's command+args into a safe spawn target. Throws WinSpawnError / cmdShimSpawn's Error. */
export function buildSpawn(spec: SpawnSpec, deps: SpawnDeps = defaultSpawnDeps()): SpawnTarget {
  const platform = deps.platform ?? process.platform
  const args = [...spec.args]
  for (const a of args) {
    if (typeof a !== 'string') throw new WinSpawnError('bad_argument')
    if (a.includes('\0')) throw new WinSpawnError('bad_argument')
  }
  if (typeof spec.command !== 'string') throw new WinSpawnError('empty')

  const base = baseNameLower(spec.command)
  if (/^npx(\.[a-z]+)?$/.test(base)) throw new WinSpawnError('npx')

  if (spec.command.toLowerCase() === 'node' || spec.command.toLowerCase() === 'node.exe') {
    const managed = deps.resolveManagedNode()
    if (!managed) throw new WinSpawnError('no_managed_node')
    return { command: managed.node, args }
  }

  const exe = normalizeExecPath(spec.command, { platform, allowUnc: deps.allowUnc })
  const ext = (platform === 'win32' ? path.win32 : path.posix).extname(exe).toLowerCase()
  if (SCRIPT_HOSTS.has(ext)) throw new WinSpawnError('script_host')
  if (ext === '.cmd' || ext === '.bat') {
    if (platform !== 'win32') throw new WinSpawnError('unsupported_extension')
    return deps.cmdShimSpawn(exe, args)
  }
  if (platform === 'win32' && ext !== '.exe') throw new WinSpawnError('unsupported_extension')
  return { command: exe, args }
}

export const KILL_ESCALATION_MS = 2000

export interface KillDeps {
  readonly platform?: NodeJS.Platform
  readonly killWindowsProcessTree: (pid: number | undefined) => void
  readonly kill: (pid: number, signal: NodeJS.Signals) => void
  readonly setTimer: (fn: () => void, ms: number) => { unref?: () => void }
}

function defaultKillDeps(): KillDeps {
  return {
    killWindowsProcessTree,
    kill: (pid, signal) => process.kill(pid, signal),
    setTimer: (fn, ms) => setTimeout(fn, ms)
  }
}

function signalGroup(kill: KillDeps['kill'], pid: number, signal: NodeJS.Signals): void {
  try {
    kill(-pid, signal)
    return
  } catch {
    /* no such group: fall back to the single process */
  }
  try {
    kill(pid, signal)
  } catch {
    /* already gone */
  }
}

/** App-quit sweep: kills the child's whole tree at once (SIGKILL to the group on posix, taskkill /T /F on Windows). */
export function killTreeNow(child: { readonly pid?: number }, deps: KillDeps = defaultKillDeps()): void {
  const pid = child.pid
  if (!pid) return
  if ((deps.platform ?? process.platform) === 'win32') {
    deps.killWindowsProcessTree(pid)
    return
  }
  signalGroup(deps.kill, pid, 'SIGKILL')
}

/** Kills the child and its descendants: taskkill /T /F on Windows, group SIGTERM then SIGKILL on posix. */
export function killTree(child: { readonly pid?: number }, deps: KillDeps = defaultKillDeps()): void {
  const pid = child.pid
  if (!pid) return
  if ((deps.platform ?? process.platform) === 'win32') {
    deps.killWindowsProcessTree(pid)
    return
  }
  signalGroup(deps.kill, pid, 'SIGTERM')
  const timer = deps.setTimer(() => signalGroup(deps.kill, pid, 'SIGKILL'), KILL_ESCALATION_MS)
  timer.unref?.()
}
