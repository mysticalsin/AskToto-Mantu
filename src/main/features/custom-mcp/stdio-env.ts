import { userInfo } from 'node:os'
import { resolveWindowsSystemRootForHost } from '../../windows-system-root'

/** The home directory from the OS account database (not the environment); undefined when it cannot be read. */
function hostHomedir(): string | undefined {
  try {
    return userInfo().homedir
  } catch {
    return undefined
  }
}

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
 * Parent names a Métis child may inherit. PATH is the parent's PATH (CLIs and npm need it), not the
 * minimal stdio PATH that buildStdioEnv pins.
 */
export const SHARED_CHILD_ENV_NAMES = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG'
] as const

/** Locale names beyond LANG (`LC_ALL`, `LC_CTYPE`, and the rest of the LC_* family). */
export const CHILD_ENV_LC_NAME = /^LC_[A-Z0-9_]+$/i

/**
 * What a registration may set (an ALLOWLIST; everything else is refused):
 *   - names in the `MCP_` namespace (`MCP_[A-Z0-9_]+`), the convention for server-specific settings;
 *   - a few presentation/locale names: LOG_LEVEL, DEBUG, TZ, NO_COLOR, FORCE_COLOR, LC_ALL, LC_CTYPE.
 * An admin can pin further exact names per server (`servers[].command.envKeys`, passed as `adminEnvKeys`).
 */
const ALLOWED_KEY = /^(MCP_[A-Z0-9_]+|LOG_LEVEL|DEBUG|TZ|NO_COLOR|FORCE_COLOR|LC_ALL|LC_CTYPE)$/i

/** Interpreter, runtime-profiler/startup-hook, loader, TLS/proxy and package-manager hooks: dropped always, even for an admin-pinned name. */
const HOOK_KEY =
  /^(NODE_.*|PYTHON.*|PERL.*|RUBY.*|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|BASH_ENV|ENV|COMSPEC|PATHEXT|PATH|PSMODULEPATH|LD_.*|DYLD_.*|ELECTRON_.*|.*_TLS_.*|COR_.*|CORECLR_.*|COMPLUS_.*|DOTNET_.*|SSLKEYLOGFILE|OPENSSL_.*|SSL_CERT_.*|REQUESTS_CA_BUNDLE|CURL_CA_BUNDLE|(HTTPS?|ALL|NO)_PROXY|GCONV_PATH|BASH_FUNC_.*|PROMPT_COMMAND|CLASSPATH|JAVA_.*|MAVEN_OPTS|GRADLE_OPTS|GEM_.*|BUNDLE_.*|LUA_.*|PHPRC|PHP_INI_SCAN_DIR|GIT_.*|NPM_CONFIG_.*|DENO_.*|BUN_.*|UV_.*|PIP_.*|XDG_CONFIG_.*)$/i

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
    // The child's PATH and SystemRoot come from the validated system root, never a raw planted variable.
    const root = resolveWindowsSystemRootForHost(base, hostHomedir())
    out.SystemRoot = root
    if (out.WINDIR !== undefined) out.WINDIR = root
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
