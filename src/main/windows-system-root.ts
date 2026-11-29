/**
 * SEC-212 W4: the Windows system directory behind every pinned `System32` tool (powershell for the ACL probe, icacls)
 * and behind the PATH of a stdio MCP child. It used to be taken from `process.env.SystemRoot || windir`, a value any
 * user-level process (`setx`, a parent that launched Métis) can set, which would redirect the very probe that decides
 * whether machine policy and a pinned executable are trusted.
 *
 * The environment value is now only a hint that is VALIDATED: it must be `<drive>:\Windows` (the only layout
 * Windows installs to), `SystemRoot`, `windir` and `SystemDrive` must not contradict each other, and anything else
 * (another folder, a UNC or device path, a relative path, traversal, NUL) yields the fixed `C:\Windows`.
 * Pure and Electron-free so it is testable on any host. `windowsUnderRoot` is the one builder for a pinned
 * tool path (`System32\\cmd.exe` and the rest); callers must not read `SystemRoot` on their own.
 */
import { userInfo } from 'node:os'

export const WINDOWS_SYSTEM_ROOT_FALLBACK = 'C:\\Windows'

function hostOsHomedir(): string | undefined {
  try {
    return userInfo().homedir
  } catch {
    return undefined
  }
}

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

const LOADED_NTDLL = /^([A-Za-z]:\\[^\\/]+)[\\/]System32[\\/]ntdll\.dll$/i

/**
 * PR633 review: the Windows directory as the OS loader reports it. `ntdll.dll` is always mapped by the kernel from
 * `<SystemRoot>\System32` before any user code runs (it is not subject to DLL search order or the environment), so
 * the path of the loaded module is an OS-backed answer to "where is Windows installed". Returns undefined when no
 * single, standard `<drive>:\Windows` answer is present.
 */
export function loaderReportedSystemRoot(loadedModules: readonly string[]): string | undefined {
  const roots = new Set<string>()
  let first: string | undefined
  for (const path of loadedModules) {
    const m = typeof path === 'string' ? LOADED_NTDLL.exec(path) : null
    if (!m || !STANDARD_ROOT.test(m[1])) continue
    roots.add(m[1].toLowerCase())
    first ??= `${m[1].slice(0, 1).toUpperCase()}${m[1].slice(1)}`
  }
  return roots.size === 1 ? first : undefined
}

let cachedHostModules: readonly string[] | undefined

/** Paths of the modules the OS loaded into this process (Node diagnostic report), cached; [] when unavailable. */
export function hostLoadedModules(): readonly string[] {
  if (cachedHostModules !== undefined) return cachedHostModules
  let out: readonly string[] = []
  try {
    if (process.platform === 'win32') {
      const report = process.report?.getReport() as { sharedObjects?: unknown } | undefined
      const objs = report?.sharedObjects
      if (Array.isArray(objs)) out = objs.filter((v): v is string => typeof v === 'string')
    }
  } catch {
    out = []
  }
  cachedHostModules = out
  return out
}

/**
 * For the live process. The loader-reported Windows directory (see `loaderReportedSystemRoot`) is authoritative, so
 * a genuine `D:\Windows` install is honoured whatever drive the profile is on. Only when the loader gives no usable
 * answer does the AUDIT3-N8 rule apply: a non-`C:` environment root must sit on the drive of the OS-reported home
 * directory (`os.userInfo()`), else the fixed `C:\Windows` wins.
 */
export function resolveWindowsSystemRootForHost(
  env: Readonly<Record<string, string | undefined>>,
  osHomedir: string | undefined,
  loadedModules: readonly string[] = hostLoadedModules()
): string {
  return (
    loaderReportedSystemRoot(loadedModules) ?? resolveWindowsSystemRoot(env, osReportedDrive(osHomedir) ?? 'unknown')
  )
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

/**
 * A file under the validated Windows directory. `parts` are literal segments (`['System32', 'cmd.exe']`).
 * An empty list is the directory itself. Pinned Windows tools build their path here so a planted
 * `SystemRoot` cannot redirect them. The loader-reported directory wins when it is present.
 */
export function windowsUnderRoot(
  parts: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
  osHomedir: string | undefined = hostOsHomedir(),
  loadedModules: readonly string[] = hostLoadedModules()
): string {
  const root = resolveWindowsSystemRootForHost(env, osHomedir, loadedModules)
  return parts.length === 0 ? root : `${root}\\${parts.join('\\')}`
}
