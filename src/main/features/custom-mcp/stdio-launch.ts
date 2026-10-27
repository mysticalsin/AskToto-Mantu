/**
 * Launch gate for custom-MCP stdio servers (CAP-30). A stdio registration only runs when the admin policy allows
 * stdio AND the executable resolves (realpath) to an admin-pinned entry whose streamed SHA-256 matches. On win32 the
 * file and its folder must also be writable only by admin principals. The same `verify` runs at draft and again
 * immediately before every spawn. Everything the OS or the registration supplies is injected, so the Windows rules
 * are testable on any host. Verdicts carry closed reason words, never a path, hash or environment value.
 */
import { createHash } from 'node:crypto'
import { createReadStream, realpathSync } from 'node:fs'
import path from 'node:path'
import type { CustomMcpTransport } from '@shared/custom-mcp'
import { listedHttpsServer, type CustomMcpPolicy, type PolicyServer } from './policy'
import { buildStdioEnv, StdioEnvError } from './stdio-env'
import {
  collectTree,
  defaultListChildren,
  defaultStat,
  defaultUid,
  entriesTrusted,
  pinnedFileTrust,
  sameIdentity,
  systemFileTrust,
  type ListChildrenFn,
  type StatFn
} from './stdio-posix-trust'
import { buildSpawn, defaultSpawnDeps, normalizeExecPath, samePinnedPath, type SpawnDeps } from './win-spawn'

type StdioTransportSpec = Extract<CustomMcpTransport, { kind: 'stdio' }>

export type StdioRefusalReason = 'not_allowed' | 'not_pinned' | 'hash_mismatch' | 'untrusted_acl' | 'bad_env'

const RULE_FOR: Record<StdioRefusalReason, string> = {
  not_allowed: 'customMcp.allowStdio',
  not_pinned: 'customMcp.stdioNotPinned',
  hash_mismatch: 'customMcp.stdioNotPinned',
  untrusted_acl: 'customMcp.stdioUntrustedAcl',
  bad_env: 'customMcp.stdioEnv'
}

/** Thrown by a wire target's `prepare` when the launch gate refuses; carries closed words only. */
export class StdioRefusedError extends Error {
  constructor(
    readonly rule: string,
    readonly reason: StdioRefusalReason
  ) {
    super(`stdio launch refused: ${reason}`)
    this.name = 'StdioRefusedError'
  }
}

export interface StdioLaunchDeps {
  readonly platform?: NodeJS.Platform
  readonly realpath?: (p: string) => string
  /** Streamed SHA-256 (lowercase hex) of the file at this path. */
  readonly hashFile?: (p: string) => Promise<string>
  /** win32 only: resolves true when the file/folder is writable only by admins. Absent, rejecting or throwing = untrusted. */
  readonly aclTrusted?: (p: string) => Promise<boolean> | boolean
  /** posix only: lstat of a path (owner, mode, identity). Default: the real filesystem. Throwing = untrusted. */
  readonly fileInfo?: StatFn
  /** posix only: the user id allowed to own the pinned file and its folders (root is always allowed). */
  readonly uid?: number
  /** Node mode: direct children of the script folder (throws on a symlink). Default: the real filesystem. */
  readonly listChildren?: ListChildrenFn
  readonly spawnDeps?: SpawnDeps
  readonly baseEnv?: Readonly<Record<string, string | undefined>>
}

export type StdioVerdict =
  | {
      ok: true
      command: string
      args: string[]
      env: Record<string, string>
      /** The verified folder of the pinned file: the child's working directory. */
      cwd: string
      windowsVerbatimArguments?: true
    }
  | { ok: false; rule: string; reason: StdioRefusalReason }

/** What a wire awaits immediately before it spawns: the re-verified command, arguments and scrubbed environment. */
export type StdioPrepare = () => Promise<{
  command: string
  args: string[]
  env: Record<string, string>
  cwd?: string
  windowsVerbatimArguments?: true
}>

/** Shells, script hosts, interpreters and package runners: the executable's bytes do not bound what they run. */
const INTERPRETER =
  /^(cmd|powershell|powershell_ise|pwsh|bash|sh|zsh|dash|ksh|csh|tcsh|fish|python[\d.]*w?|py|pyw|uv|uvx|java|javaw|deno|bun|bunx|node|wscript|cscript|mshta|rundll32|regsvr32|perl|ruby|php|docker|env|osascript|git|awk|gawk|nawk|mawk|npm|pnpm|yarn)(\.exe|\.cmd|\.bat|\.com)?$/i

/** `npx` itself (any extension): always refused. */
const NPX_NAME = /^npx(\.[a-z]+)?$/i
/** Node-mode scripts that are package runners: `npx-cli.js` is refused, the others need their arguments pinned. */
const NPX_SCRIPT = /^npx(-cli)?\.(c|m)?js$/i
const PM_SCRIPT = /^(npm|pnpm|yarn|corepack)(-cli)?\.(c|m)?js$/i

const baseOf = (p: string): string => p.split(/[\\/]/).pop() ?? ''

/** SHA-256 of a file, read as a stream (never loaded whole). */
export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
  })
}

/** Bare `node` means the managed Node running the pinned script (the first argument). */
const isNodeMode = (t: StdioTransportSpec): boolean => /^node(\.exe)?$/i.test(t.executable)

const deny = (reason: StdioRefusalReason): StdioVerdict => ({ ok: false, rule: RULE_FOR[reason], reason })

export function createStdioLauncher(deps: StdioLaunchDeps = {}) {
  const platform = deps.platform ?? process.platform
  const realpath = deps.realpath ?? ((p: string) => realpathSync.native(p))
  const hashFile = deps.hashFile ?? sha256File
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  const stat = deps.fileInfo ?? defaultStat
  const uid = deps.uid ?? defaultUid()
  const listChildren = deps.listChildren ?? defaultListChildren

  /**
   * Normalises and validates a path BEFORE any filesystem call: a UNC, `//`, `\\?\` or device path, a drive-relative
   * or relative path would make `realpath`, the ACL probe or the hash open an SMB/WebDAV session (NTLM leak) before
   * any refusal ran. Returns the normalised path, or null (refused; nothing touched).
   */
  const safePath = (p: string | undefined): string | null => {
    if (typeof p !== 'string' || /^[\\/]{2}/.test(p)) return null
    try {
      return normalizeExecPath(p, { platform, allowUnc: false })
    } catch {
      return null
    }
  }

  /** Every path admin-only writable? Probes run in parallel (async, never blocking main); any error or absence = no. */
  const allTrusted = async (paths: readonly string[]): Promise<boolean> => {
    const verdicts = await Promise.all(
      paths.map(async (p) => {
        try {
          return (await deps.aclTrusted?.(p)) === true
        } catch {
          return false
        }
      })
    )
    return verdicts.every(Boolean)
  }

  /** The file the pin names: the script for bare `node` (it runs under the managed Node), else the executable. */
  const pinTarget = (t: StdioTransportSpec): string | undefined => (isNodeMode(t) ? t.args[0] : t.executable)

  const same = (a: string, b: string): boolean => samePinnedPath(a, b, { platform, realpath })

  /** The validated, normalised pin target (the input to every filesystem call), or null. */
  const safeTarget = (t: StdioTransportSpec): string | null => safePath(pinTarget(t))

  /** The resolved path (symlinks, win32 8.3 names), or null when it cannot be resolved. */
  const resolved = (p: string): string | null => {
    try {
      return realpath(p)
    } catch {
      return null
    }
  }

  /** The pinned entry (and the allowlist entry when the policy has a servers list) for this transport, or null. */
  function match(
    t: StdioTransportSpec,
    policy: CustomMcpPolicy
  ): { sha256: string; server: PolicyServer | null } | null {
    const target = safeTarget(t)
    if (!target) return null
    const samePinned = (pinPath: string): boolean => {
      const p = safePath(pinPath)
      return p !== null && same(p, target)
    }
    const pin = policy.stdioExecutables.find((e) => samePinned(e.path))
    if (!pin) return null
    // A shell or interpreter proves nothing by its bytes (`python -c ...`): it is only admitted with the full args pinned.
    // The registration's own file name proves nothing: a symlink or an 8.3 short name can alias an interpreter. Judge the
    // resolved file and the admin's pinned file as well.
    const names = [target, safePath(pin.path), resolved(target)].filter((p): p is string => p !== null).map(baseOf)
    const node = isNodeMode(t)
    // `npx` (and `npx-cli.js` in node mode) is never admitted, whatever its pinned arguments.
    if (names.some((n) => (node ? NPX_SCRIPT : NPX_NAME).test(n))) return null
    const interpreter = names.some((n) => INTERPRETER.test(n) || (node && PM_SCRIPT.test(n)))
    if (policy.servers === null) return interpreter ? null : { sha256: pin.sha256, server: null }
    const server = policy.servers.find(
      (s): s is Extract<PolicyServer, { kind: 'command' }> =>
        s.kind === 'command' && s.sha256 === pin.sha256 && samePinned(s.path)
    )
    if (!server) return null
    // The pin covers the invocation: a listed server always pins its arguments (an empty list = no arguments), an
    // interpreter or shell never runs without them, and the registration's own arguments (after the script in node
    // mode) must equal the pinned ones. A renderer can therefore never choose the arguments of an admin-pinned file.
    if (!server.args) return null
    const given = node ? t.args.slice(1) : t.args
    if (given.length !== server.args.length || given.some((a, i) => a !== server.args![i])) return null
    return { sha256: pin.sha256, server }
  }

  return {
    /** Synchronous policy check (no hashing): allowStdio and a pinned path. Cheap enough for every policy gate. */
    pinned: (t: StdioTransportSpec, policy: CustomMcpPolicy): boolean => policy.allowStdio && match(t, policy) !== null,

    /** Allowlist lookup for a stdio server (no list = listed, unrestricted). */
    listed(t: StdioTransportSpec, policy: CustomMcpPolicy): ReturnType<typeof listedHttpsServer> {
      const m = match(t, policy)
      return m ? { listed: true, entry: m.server } : { listed: false }
    },

    /** Full check: policy, pin, ACL (win32), streamed hash, spawn target and environment. */
    async verify(t: StdioTransportSpec, policy: CustomMcpPolicy): Promise<StdioVerdict> {
      if (!policy.allowStdio) return deny('not_allowed')
      const m = match(t, policy)
      const target = safeTarget(t)
      if (!m || !target) return deny('not_pinned')
      let real: string
      try {
        real = realpath(target)
      } catch {
        return deny('not_pinned')
      }
      if (platform === 'win32' && !(await allTrusted([real, pathApi.dirname(real)]))) return deny('untrusted_acl')
      // posix: the file, its folder and every folder above must be owned by the user or root and not group/world-writable.
      const before = platform === 'win32' ? null : await pinnedFileTrust(real, stat, uid)
      if (platform !== 'win32' && !before) return deny('untrusted_acl')
      let digest: string
      try {
        digest = await hashFile(real)
      } catch {
        return deny('hash_mismatch')
      }
      if (before) {
        // Same check again after the hash: the bytes hashed must be the file that still sits at the path we spawn.
        const after = await pinnedFileTrust(real, stat, uid)
        if (!after) return deny('untrusted_acl')
        if (!sameIdentity(before, after)) return deny('hash_mismatch')
      }
      if (digest.toLowerCase() !== m.sha256) return deny('hash_mismatch')

      const spawnDeps = deps.spawnDeps ?? defaultSpawnDeps()
      let spawn: ReturnType<typeof buildSpawn>
      try {
        buildSpawn({ command: t.executable, args: t.args }, { ...spawnDeps, platform })
        const node = isNodeMode(t)
        // The pinned real path is what runs, so a later symlink retarget cannot redirect the launch.
        spawn = buildSpawn(
          node ? { command: t.executable, args: [real, ...t.args.slice(1)] } : { command: real, args: t.args },
          { ...spawnDeps, platform }
        )
      } catch {
        return deny('not_pinned')
      }
      // Node mode runs the managed node.exe: it and its folder must not be writable by a standard user either.
      if (
        platform === 'win32' &&
        isNodeMode(t) &&
        !(await allTrusted([spawn.command, pathApi.dirname(spawn.command)]))
      ) {
        return deny('untrusted_acl')
      }
      if (isNodeMode(t)) {
        // The script's `require` dependencies are not hashed: nothing inside its folder may be writable by others.
        if (platform !== 'win32' && !(await systemFileTrust(spawn.command, stat, uid))) return deny('untrusted_acl')
        const tree = await collectTree(pathApi.dirname(real), listChildren, pathApi.join)
        if (!tree) return deny('untrusted_acl')
        const trusted =
          platform === 'win32'
            ? await allTrusted(tree.filter((e) => e.dir).map((e) => e.path))
            : await entriesTrusted(tree, stat, uid)
        if (!trusted) return deny('untrusted_acl')
      }
      try {
        const env = buildStdioEnv({
          platform,
          baseEnv: deps.baseEnv,
          registrationEnv: t.env,
          adminEnvKeys: m.server?.kind === 'command' ? m.server.envKeys : undefined
        })
        // Only cmdShimSpawn (a vetted .cmd/.bat shim) may switch off libuv's argument quoting; never a basename guess.
        return {
          ok: true,
          command: spawn.command,
          args: spawn.args,
          env: platform === 'win32' ? { ...env, NoDefaultCurrentDirectoryInExePath: '1' } : env,
          cwd: pathApi.dirname(real),
          ...(spawn.windowsVerbatimArguments === true ? { windowsVerbatimArguments: true } : {})
        }
      } catch (e) {
        if (e instanceof StdioEnvError) return deny('bad_env')
        throw e
      }
    }
  }
}

export type StdioLauncher = ReturnType<typeof createStdioLauncher>

/** Display-safe label for the owner: the file name only, control characters removed, bounded. */
export function stdioDisplayName(t: StdioTransportSpec): string {
  const base = (t.executable.split(/[\\/]/).pop() ?? '').replace(/[^\x20-\x7e]/g, '').slice(0, 64)
  return `local process: ${base}`
}

function safeHost(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

/** What the owner sees as the target: the host for https, `local process: <file name>` for stdio. */
export function targetLabel(t: CustomMcpTransport): string {
  return t.kind === 'https' ? safeHost(t.url) : stdioDisplayName(t)
}

/** The wire target for a stdio registration: `prepare` is the launch gate, awaited by the wire right before each spawn. */
export function stdioTarget(
  launcher: StdioLauncher,
  spec: StdioTransportSpec,
  policy: CustomMcpPolicy
): {
  url: string
  headers: Record<string, string>
  guard: () => null
  maxTools: number
  stdio: { prepare: StdioPrepare }
} {
  const prepare: StdioPrepare = async () => {
    const verdict = await launcher.verify(spec, policy)
    if (!verdict.ok) throw new StdioRefusedError(verdict.rule, verdict.reason)
    return verdict
  }
  return { url: '', headers: {}, guard: () => null, maxTools: policy.maxTools, stdio: { prepare } }
}
