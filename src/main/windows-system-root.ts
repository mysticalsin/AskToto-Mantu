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

export function resolveWindowsSystemRoot(env: Readonly<Record<string, string | undefined>>): string {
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
  return first
}
