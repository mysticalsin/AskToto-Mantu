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

const BLOCKED_KEY = /^(NODE_OPTIONS|LD_.*|DYLD_.*|ELECTRON_.*)$|KEY|TOKEN|SECRET/i
const VALID_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/

export interface StdioEnvOptions {
  readonly platform?: NodeJS.Platform
  readonly baseEnv?: Readonly<Record<string, string | undefined>>
  readonly registrationEnv?: Readonly<Record<string, string>>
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
    if (BLOCKED_KEY.test(key)) throw new StdioEnvError(key)
    if (reserved.has(win ? key.toUpperCase() : key)) throw new StdioEnvError(key)
    out[key] = value
  }
  return out
}
