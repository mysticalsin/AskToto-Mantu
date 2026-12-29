/**
 * Validated Windows directory, and the system tools launched from it.
 *
 * SystemRoot used to be taken from the environment, which any user-level process can set, and that pointed
 * children at a planted folder. The environment value is now only a hint: it must be `<drive>:\Windows`
 * (the only layout Windows installs to), SystemRoot, windir and SystemDrive must not contradict each other,
 * and anything else (another folder, a UNC or device path, a relative path, traversal, NUL) yields `C:\Windows`.
 * When this process is on Windows, the loader-reported ntdll path is authoritative.
 *
 * system32Path() builds tool paths from that root. explorer.exe and notepad.exe live in the Windows
 * directory; every other built-in lives in System32. resolveComSpec() never spawns the environment string:
 * ComSpec is kept only when it is exactly the validated System32 cmd.exe, and that value is the pin.
 * On macOS and Linux, resolveLoginShell() accepts SHELL only when it is an absolute path listed in
 * /etc/shells, no parent of that list or of the shell is group- or world-writable, and the shell file
 * itself is not group- or world-writable. Otherwise the shell is /bin/zsh.
 * The live profile directory is the OS account home, so a planted HOME cannot corroborate another drive.
 * Electron-free so it is testable on any host.
 */
import { readFile, stat } from 'node:fs/promises'
import { userInfo } from 'node:os'

export const WINDOWS_SYSTEM_ROOT_FALLBACK = 'C:\\Windows'
export const LOGIN_SHELL_FALLBACK = '/bin/zsh'
export const LOGIN_SHELLS_FILE = '/etc/shells'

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
 * The Windows directory as the OS loader reports it. `ntdll.dll` is mapped by the kernel from
 * `<SystemRoot>\System32` before any user code runs, so the path of the loaded module is an OS-backed answer.
 * Returns undefined when no single, standard `<drive>:\Windows` answer is present.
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
 * For the live process. The loader-reported Windows directory is authoritative, so a genuine `D:\Windows`
 * install is honoured whatever drive the profile is on. Only when the loader gives no usable answer does a
 * non-`C:` environment root have to sit on the drive of the OS-reported home directory, else `C:\Windows` wins.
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

const TOOL_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const WINDOWS_DIRECTORY_TOOL = /^(explorer|notepad)\.exe$/i
const GROUP_OR_WORLD_WRITABLE = 0o022

export type WindowsToolHints = {
  env?: Readonly<Record<string, string | undefined>>
  osHomedir?: string
  loadedModules?: readonly string[]
}

function toolEnv(hints?: WindowsToolHints): Readonly<Record<string, string | undefined>> {
  if (hints) return hints.env ?? {}
  return process.env
}

/** OS account home. A planted HOME or USERPROFILE must not corroborate a non-C: Windows directory. */
function hostProfileDir(): string | undefined {
  try {
    return userInfo().homedir
  } catch {
    return undefined
  }
}

/** Root for one launch. Hints skip the live host so a test can pin the loader and the profile drive. */
function validatedRoot(hints?: WindowsToolHints): string {
  if (hints) return resolveWindowsSystemRootForHost(hints.env ?? {}, hints.osHomedir, hints.loadedModules ?? [])
  return resolveWindowsSystemRootForHost(process.env, hostProfileDir())
}

function isToolSegment(segment: string): boolean {
  return TOOL_SEGMENT.test(segment) && !segment.endsWith('.')
}

/**
 * Absolute path for one built-in. `name` is a relative tool under System32, or explorer.exe / notepad.exe
 * which ship in the Windows directory. A `..` segment, a drive, a slash-escape, or a trailing space throws.
 * Backslashes are written out: host path.join() would emit `/` when a win32 test runs on another OS.
 */
export function system32Path(name: string, hints?: WindowsToolHints): string {
  const segments = typeof name === 'string' ? name.split(/[\\/]+/) : []
  if (segments.length === 0 || segments.some((segment) => !isToolSegment(segment))) {
    throw new Error('refusing system tool name')
  }
  const root = validatedRoot(hints)
  if (segments.length === 1 && WINDOWS_DIRECTORY_TOOL.test(segments[0])) return `${root}\\${segments[0]}`
  return `${root}\\System32\\${segments.join('\\')}`
}

/**
 * The folder for the data of the whole computer, `<drive>:\ProgramData` on the drive Windows runs from. A person can
 * set the variable of that name, so it is not asked.
 */
export function programDataPath(hints?: WindowsToolHints): string {
  return `${validatedRoot(hints).slice(0, 2)}\\ProgramData`
}

/**
 * The variables a built-in tool gets when its answer must not depend on the person: the Windows folder, and the
 * person's folders as the account names them. A person can set any variable, and some stop or steer .NET and
 * PowerShell. Node adds the person's value of the names below when one is missing, so each of them is given.
 */
export function systemToolEnv(hints?: WindowsToolHints): Record<string, string> {
  const root = validatedRoot(hints)
  const home = (hints ? hints.osHomedir : hostProfileDir()) ?? root
  const temp = `${home}\\AppData\\Local\\Temp`
  return {
    SystemRoot: root,
    windir: root,
    SystemDrive: root.slice(0, 2),
    PATH: `${root}\\System32;${root}`,
    USERPROFILE: home,
    HOMEDRIVE: home.slice(0, 2),
    HOMEPATH: home.slice(2),
    TEMP: temp,
    TMP: temp,
    USERNAME: '',
    USERDOMAIN: '',
    LOGONSERVER: ''
  }
}

/**
 * cmd.exe for a Windows spawn. ComSpec is kept only when it is exactly the validated System32 cmd.exe.
 * Every other spelling, including one that only normalizes onto that file, is discarded. The returned
 * path is always the pin, so the environment string never reaches CreateProcess.
 */
export function resolveComSpec(hints?: WindowsToolHints): string {
  const pin = system32Path('cmd.exe', hints)
  const offered = lookup(toolEnv(hints), 'ComSpec')
  return offered === pin ? offered : pin
}

export type LoginShellStat = { mode: number; isFile: boolean }

export type LoginShellIo = {
  readShells: () => Promise<string>
  stat: (path: string) => Promise<LoginShellStat | undefined>
}

const shellsCache: { current?: Promise<string> } = {}

/** Test seam. Production reads /etc/shells once for the life of the process. */
export function clearLoginShellCacheForTests(): void {
  shellsCache.current = undefined
}

/** Reads once. A rejected or non-string load is cached as '' so a missing file stays fail-closed. */
export function cachedRead(cache: { current?: Promise<string> }, read: () => Promise<string>): Promise<string> {
  cache.current ??= Promise.resolve()
    .then(read)
    .then(
      (text) => (typeof text === 'string' ? text : ''),
      () => ''
    )
  return cache.current
}

function parseLoginShells(text: string): Set<string> {
  const listed = new Set<string>()
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue
    listed.add(trimmed)
  }
  return listed
}

/** Absolute, lexical path: no NUL, no backslash, no empty / `.` / `..` segment, no padding. */
function isAcceptableShellPath(candidate: string): boolean {
  if (candidate.length === 0 || candidate !== candidate.trim()) return false
  if (!candidate.startsWith('/') || candidate.includes('\0') || candidate.includes('\\')) return false
  if (candidate.includes('\n') || candidate.includes('\r')) return false
  const parts = candidate.split('/')
  return parts.length > 1 && parts.slice(1).every((part) => part.length > 0 && part !== '.' && part !== '..')
}

function modeIsSafe(info: LoginShellStat | undefined): boolean {
  if (!info || !Number.isSafeInteger(info.mode) || info.mode < 0) return false
  return (info.mode & GROUP_OR_WORLD_WRITABLE) === 0
}

function isTrustedFile(info: LoginShellStat | undefined): boolean {
  return Boolean(info?.isFile) && modeIsSafe(info)
}

/** A directory on the way to the shell. A group- or world-writable parent can replace the binary. */
function isTrustedDirectory(info: LoginShellStat | undefined): boolean {
  return Boolean(info) && info?.isFile === false && modeIsSafe(info)
}

async function parentDirectoriesTrusted(candidate: string, statFn: LoginShellIo['stat']): Promise<boolean> {
  const parts = candidate.split('/')
  let dir = ''
  for (let i = 1; i < parts.length - 1; i++) {
    dir += `/${parts[i]}`
    if (!isTrustedDirectory(await statFn(dir))) return false
  }
  return true
}

async function statPath(target: string): Promise<LoginShellStat | undefined> {
  try {
    const info = await stat(target)
    return { mode: info.mode, isFile: info.isFile() }
  } catch {
    return undefined
  }
}

function defaultLoginShellIo(): LoginShellIo {
  return {
    readShells: () => cachedRead(shellsCache, () => readFile(LOGIN_SHELLS_FILE, 'utf8')),
    stat: statPath
  }
}

/**
 * Login shell for macOS and Linux. SHELL is kept only when it is an absolute path listed in /etc/shells,
 * that list is not group- or world-writable, no parent directory is group- or world-writable, and the shell
 * file is not group- or world-writable. The shells list is read once and cached. Otherwise the shell is /bin/zsh.
 */
export async function resolveLoginShell(
  env: Readonly<Record<string, string | undefined>> = process.env,
  io?: LoginShellIo
): Promise<string> {
  const ports = io ?? defaultLoginShellIo()
  let listed = new Set<string>()
  try {
    const fileInfo = await ports.stat(LOGIN_SHELLS_FILE)
    const parentsOk = await parentDirectoriesTrusted(LOGIN_SHELLS_FILE, ports.stat)
    if (isTrustedFile(fileInfo) && parentsOk) listed = parseLoginShells(await ports.readShells())
  } catch {
    listed = new Set()
  }
  const raw = lookup(env, 'SHELL')
  if (typeof raw !== 'string' || !isAcceptableShellPath(raw) || !listed.has(raw)) return LOGIN_SHELL_FALLBACK
  try {
    if (!(await parentDirectoriesTrusted(raw, ports.stat))) return LOGIN_SHELL_FALLBACK
    if (!isTrustedFile(await ports.stat(raw))) return LOGIN_SHELL_FALLBACK
  } catch {
    return LOGIN_SHELL_FALLBACK
  }
  return raw
}
