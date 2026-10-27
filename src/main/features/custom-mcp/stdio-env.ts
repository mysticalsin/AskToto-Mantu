/**
 * Environment for a stdio MCP server: an allowlist copied from the host environment, a minimal fixed
 * PATH, and the registration's own variables, which may never carry secrets or loader/runtime hooks.
 * Errors name the key (a registration-supplied identifier), never a value.
 */
export class StdioEnvError extends Error {
  constructor(readonly key: string) {
    super(`stdio environment variable refused: ${key.slice(0, 64)}`)
    this.name = 'StdioEnvError'
  }
}

const WIN_ALLOW = ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'] as const
const POSIX_ALLOW = ['HOME', 'TMPDIR', 'LANG'] as const

/**
 * What a registration may set (an ALLOWLIST; everything else is refused):
 *   - names in the `MCP_` namespace (`MCP_[A-Z0-9_]+`), the convention for server-specific settings;
 *   - a few presentation/locale names: LOG_LEVEL, DEBUG, TZ, NO_COLOR, FORCE_COLOR, LC_ALL, LC_CTYPE.
 * An admin can pin further exact names per server (`servers[].command.envKeys`, passed as `adminEnvKeys`).
 */
const ALLOWED_KEY = /^(MCP_[A-Z0-9_]+|LOG_LEVEL|DEBUG|TZ|NO_COLOR|FORCE_COLOR|LC_ALL|LC_CTYPE)$/i

/** Interpreter, loader and TLS hooks: dropped always, even for an admin-pinned name. */
const HOOK_KEY =
  /^(NODE_.*|PYTHON.*|PERL.*|RUBY.*|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|BASH_ENV|ENV|COMSPEC|PATHEXT|PATH|PSMODULEPATH|LD_.*|DYLD_.*|ELECTRON_.*|.*_TLS_.*)$/i

/** Secret-looking names: refused unless an admin pinned that exact name. */
const SECRET_KEY = /PASSWORD|PASSWD|SECRET|TOKEN|KEY|CREDENTIAL|AUTH|COOKIE/i
const VALID_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/

export interface StdioEnvOptions {
  readonly platform?: NodeJS.Platform
  readonly baseEnv?: Readonly<Record<string, string | undefined>>
  readonly registrationEnv?: Readonly<Record<string, string>>
  /** Exact names the admin pinned for this server; they bypass the allowlist and the secret-name check only. */
  readonly adminEnvKeys?: readonly string[]
}

export function buildStdioEnv(opts: StdioEnvOptions = {}): Record<string, string> {
  const win = (opts.platform ?? process.platform) === 'win32'
  const base = opts.baseEnv ?? process.env
  const allow: readonly string[] = win ? WIN_ALLOW : POSIX_ALLOW
  const out: Record<string, string> = {}

  const lookup = (name: string): string | undefined => {
    if (!win) return base[name]
    const hit = Object.keys(base).find((k) => k.toUpperCase() === name.toUpperCase())
    return hit === undefined ? undefined : base[hit]
  }
  for (const name of allow) {
    const v = lookup(name)
    if (typeof v === 'string' && v !== '' && !v.includes('\0')) out[name] = v
  }
  if (win) {
    const root = out.SystemRoot ?? 'C:\\Windows'
    out.PATH = `${root}\\System32;${root}`
  } else {
    out.PATH = '/usr/bin:/bin'
  }

  const reserved = new Set([...allow, 'PATH'].map((k) => (win ? k.toUpperCase() : k)))
  for (const [key, value] of Object.entries(opts.registrationEnv ?? {})) {
    if (!VALID_KEY.test(key) || typeof value !== 'string' || value.includes('\0')) {
      throw new StdioEnvError(key)
    }
    if (HOOK_KEY.test(key)) throw new StdioEnvError(key)
    const pinned = (opts.adminEnvKeys ?? []).some((k) => (win ? k.toUpperCase() === key.toUpperCase() : k === key))
    if (!pinned && (!ALLOWED_KEY.test(key) || SECRET_KEY.test(key))) throw new StdioEnvError(key)
    if (reserved.has(win ? key.toUpperCase() : key)) throw new StdioEnvError(key)
    out[key] = value
  }
  return out
}
