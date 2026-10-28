/**
 * SEC-212 W4: the Windows system directory behind every pinned `System32` tool (powershell for the ACL probe, icacls)
 * and behind the PATH of a stdio MCP child. It used to be taken from `process.env.SystemRoot || windir`, a value any
 * user-level process (`setx`, a parent that launched Métis) can set, which would redirect the very probe that decides
 * whether machine policy and a pinned executable are trusted.
 *
 * The environment value is now only a hint that is VALIDATED: it must be `<drive>:\Windows` (the only layout
 * Windows installs to), `SystemRoot`, `windir` and `SystemDrive` must not contradict each other, and anything else
 * (another folder, a UNC or device path, a relative path, traversal, NUL) yields the fixed `C:\Windows`.
 * Pure and Electron-free so it is testable on any host.
 */
export const WINDOWS_SYSTEM_ROOT_FALLBACK = 'C:\\Windows'

const STANDARD_ROOT = /^[A-Za-z]:\\Windows$/i
const DRIVE = /^[A-Za-z]:$/

function lookup(env: Readonly<Record<string, string | undefined>>, name: string): string | undefined {
  const hit = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase())
  return hit === undefined ? undefined : env[hit]
}

/** The drive letter ("C:") of a path the OS itself reported (not the environment), or undefined when it has none. */
export function osReportedDrive(osPath: string | undefined): string | undefined {
  const m = typeof osPath === 'string' ? /^([A-Za-z]:)[\\/]/.exec(osPath) : null
  return m ? m[1].toUpperCase() : undefined
}

/**
 * AUDIT3-N8: for the live process. A non-`C:` system root is honoured only when the OS-reported home directory
 * (`os.userInfo()`, read from the account database, not from the environment) sits on that same drive; otherwise
 * the fixed `C:\Windows` wins. Fails closed (fallback) when the OS gives no usable drive.
 */
export function resolveWindowsSystemRootForHost(
  env: Readonly<Record<string, string | undefined>>,
  osHomedir: string | undefined
): string {
  return resolveWindowsSystemRoot(env, osReportedDrive(osHomedir) ?? 'unknown')
}

/**
 * `osDrive`, when given, is a drive the OS reports independently of the environment. A root on any other drive
 * than the fixed fallback's must match it, so a planted-but-self-consistent `D:\Windows` cannot be honoured.
 */
export function resolveWindowsSystemRoot(env: Readonly<Record<string, string | undefined>>, osDrive?: string): string {
  const roots = [lookup(env, 'SystemRoot'), lookup(env, 'windir')].filter((v): v is string => v !== undefined)
  if (roots.length === 0) return WINDOWS_SYSTEM_ROOT_FALLBACK
  const trimmed = roots.map((v) => v.replace(/\\$/, ''))
  if (!trimmed.every((v) => STANDARD_ROOT.test(v))) return WINDOWS_SYSTEM_ROOT_FALLBACK
  const first = trimmed[0]
  if (!trimmed.every((v) => v.toLowerCase() === first.toLowerCase())) return WINDOWS_SYSTEM_ROOT_FALLBACK
  const drive = lookup(env, 'SystemDrive')
  if (drive !== undefined) {
    if (!DRIVE.test(drive) || drive.toLowerCase() !== first.slice(0, 2).toLowerCase()) {
      return WINDOWS_SYSTEM_ROOT_FALLBACK
    }
  }
  if (
    osDrive !== undefined &&
    first.slice(0, 2).toLowerCase() !== WINDOWS_SYSTEM_ROOT_FALLBACK.slice(0, 2).toLowerCase()
  ) {
    if (!DRIVE.test(osDrive) || osDrive.toLowerCase() !== first.slice(0, 2).toLowerCase()) {
      return WINDOWS_SYSTEM_ROOT_FALLBACK
    }
  }
  return first
}
