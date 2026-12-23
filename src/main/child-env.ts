import { userInfo } from 'node:os'
import { CHILD_ENV_LC_NAME, SHARED_CHILD_ENV_NAMES } from './features/custom-mcp/stdio-env'
import { childProxyEnv, type ChildProxyTarget } from './net/child-proxy'
import { resolveWindowsSystemRootForHost } from './windows-system-root'

/**
 * Environment for a Metis child. Copies the shared allowlist and LC_* from the parent, takes
 * SystemRoot from the Windows validator, then adds only the caller's named extras. Provider API
 * keys and the operator ingest secret never pass, even when a caller puts them in extras.
 * DUST_API_KEY and LLAMA_API_KEY are the exceptions: explicit session credentials for that child,
 * never values inherited from the parent.
 */

const API_KEY_EXCEPTIONS = new Set(['DUST_API_KEY', 'LLAMA_API_KEY'])
const VALID_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/
const SECRET_SEGMENT = /(?:^|_)(?:KEY|SECRET|PASSWD|PASSWORD|TOKEN|CREDENTIAL)(?:$|_)/
const DANGEROUS_KEY = new Set(['__proto__', 'constructor', 'prototype'])

function hostHomedir(): string | undefined {
  try {
    return userInfo().homedir
  } catch {
    return undefined
  }
}

function copyable(value: string | undefined): value is string {
  return typeof value === 'string' && value !== '' && !value.includes('\0')
}

function lookup(base: Readonly<Record<string, string | undefined>>, name: string, win: boolean): string | undefined {
  if (!win) return base[name]
  const hit = Object.keys(base).find((key) => key.toUpperCase() === name.toUpperCase())
  return hit === undefined ? undefined : base[hit]
}

function blockedName(name: string): boolean {
  const upper = name.toUpperCase()
  // Explicit session credentials for that one child. Never copied from the parent allowlist.
  if (API_KEY_EXCEPTIONS.has(upper)) return false
  // Claude session vars stay off. cliEnv sets the traffic switch after this filter.
  if (upper.startsWith('CLAUDE_CODE') || upper === 'CLAUDECODE') return true
  if (upper === 'CLAUDE_AGENT_SDK_VERSION' || upper === 'CLAUDE_TMPDIR') return true
  if (upper === 'METIS_OPERATOR_INGEST_SECRET') return true
  if (upper.startsWith('OPENAI_') || upper.startsWith('ANTHROPIC_')) return true
  if (DANGEROUS_KEY.has(name.toLowerCase())) return true
  return SECRET_SEGMENT.test(upper)
}

function reservedWindowsName(name: string): boolean {
  const upper = name.toUpperCase()
  return upper === 'SYSTEMROOT' || upper === 'WINDIR'
}

export interface ChildEnvOptions {
  readonly platform?: NodeJS.Platform
  readonly baseEnv?: Readonly<Record<string, string | undefined>>
}

export function childEnv(
  extra?: Readonly<Record<string, string | undefined>>,
  opts: ChildEnvOptions = {}
): NodeJS.ProcessEnv {
  const win = (opts.platform ?? process.platform) === 'win32'
  const base = opts.baseEnv ?? process.env
  const out: NodeJS.ProcessEnv = {}
  for (const name of SHARED_CHILD_ENV_NAMES) {
    const value = lookup(base, name, win)
    if (copyable(value)) out[name] = value
  }
  for (const [key, value] of Object.entries(base)) {
    if (!CHILD_ENV_LC_NAME.test(key) || !copyable(value) || blockedName(key)) continue
    out[win ? key.toUpperCase() : key] = value
  }
  if (win) {
    const root = resolveWindowsSystemRootForHost(base, hostHomedir())
    out.SystemRoot = root
    out.WINDIR = root
  }
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      if (!VALID_KEY.test(key) || !copyable(value) || blockedName(key) || reservedWindowsName(key)) continue
      out[key] = value
    }
  }
  return out
}

/** The Windows directory a child may trust. A planted SystemRoot falls back to C:\Windows. */
export function validatedWindowsSystemRoot(base: Readonly<Record<string, string | undefined>> = process.env): string {
  return resolveWindowsSystemRootForHost(base, hostHomedir())
}

/** Directories a CLI reads for its own login. Never an API key. */
export function providerLoginEnv(
  provider: string,
  base: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const out: Record<string, string> = {}
  const take = (name: string): void => {
    const value = lookup(base, name, platform === 'win32')
    if (copyable(value)) out[name] = value
  }
  if (provider === 'claude-cli') {
    // Claude Code stores the interactive login under CLAUDE_CONFIG_DIR, otherwise ~/.claude.
    take('CLAUDE_CONFIG_DIR')
  } else if (provider === 'codex-cli') {
    // Codex reads auth from CODEX_HOME, otherwise ~/.codex under HOME.
    take('CODEX_HOME')
  }
  // gemini-cli login is the OAuth file at $HOME/.gemini/oauth_creds.json. HOME is already shared.
  return out
}

const GUI_CLI_DIRS = ['/opt/homebrew/bin', '/usr/local/bin'] as const

/** A home directory that can sit on PATH. A colon, break, or relative path would inject another entry. */
function cliHomePrefix(home: string | undefined): string | null {
  if (!home || !home.startsWith('/') || /[:\0\r\n]/.test(home)) return null
  return `${home}/.local/bin`
}

/**
 * Finder and Dock launch with a short PATH. Prepend the login-shell locations a CLI install uses.
 * Windows keeps the path `childEnv` already built. Never invokes a shell.
 */
export function withCliSearchPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  if (platform === 'win32') return env
  const prefix = [cliHomePrefix(env.HOME), ...GUI_CLI_DIRS].filter((dir): dir is string => dir !== null)
  const current = (env.PATH ?? '').split(':').filter((part) => part.length > 0)
  const seen = new Set(current)
  const head = prefix.filter((dir) => !seen.has(dir))
  if (head.length === 0) return env
  return { ...env, PATH: [...head, ...current].join(':') }
}

export { redactUrlCredentials } from './net/proxy-url'

/** What a CLI assistant gets beyond the shared allowlist: its login folder and the way out to its service. */
export function providerChildEnv(provider: string): Record<string, string> {
  return { ...providerLoginEnv(provider), ...childProxyEnv(provider as ChildProxyTarget) }
}
