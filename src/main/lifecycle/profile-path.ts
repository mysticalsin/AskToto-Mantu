/**
 * profile-path.ts — the userData path as Chromium must see it on Windows (WIN-LONGPATH).
 *
 * Proven on the Windows acceptance run: with a 315-character userData path the app quit silently with exit code 0
 * because `requestSingleInstanceLock()` returned false. Chromium's ProcessSingleton creates its `lockfile` in
 * userData with a plain Win32 call, and the shipped executable's manifest does not declare `longPathAware`, so that
 * call fails past MAX_PATH whatever HKLM LongPathsEnabled says. The same path handed over with the `\\?\` verbatim
 * prefix launched, quit and left no process behind with LongPathsEnabled 0 and 1, and a 237-character path
 * without the prefix also passed. The prefix turns off Win32 path parsing and the MAX_PATH limit for that handle.
 *
 * Only long Windows paths change; every other path is returned as given.
 */
import { win32 } from 'node:path'

/** Characters from which a profile path is prefixed: well under 260 so files nested inside it still fit. */
export const LONG_PROFILE_THRESHOLD = 160

export function chromiumProfilePath(userData: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32' || userData.length < LONG_PROFILE_THRESHOLD) return userData
  if (userData.startsWith('\\\\?\\') || userData.startsWith('\\\\.\\') || userData.startsWith('//?/')) return userData
  if (!win32.isAbsolute(userData)) return userData
  // Verbatim paths are not normalised by Windows, so do it here: backslashes only, no '.', '..' or trailing separator.
  const normal = win32.normalize(userData).replace(/\\+$/, '')
  if (normal.startsWith('\\\\')) return `\\\\?\\UNC\\${normal.slice(2)}`
  return /^[A-Za-z]:\\/.test(normal) ? `\\\\?\\${normal}` : userData
}

/** Drop a verbatim prefix for comparisons and ShellExecute. Device paths (`\\.\`) stay as given. */
export function withoutVerbatimPrefix(filePath: string): string {
  if (filePath.startsWith('\\\\?\\UNC\\')) return `\\\\${filePath.slice('\\\\?\\UNC\\'.length)}`
  if (filePath.startsWith('\\\\?\\')) return filePath.slice('\\\\?\\'.length)
  return filePath
}

export interface ChromiumProfileApp {
  getPath(name: 'userData' | 'logs'): string
  setPath(name: 'userData' | 'logs', path: string): void
}

/**
 * Install the profile Chromium locks. An explicit env path is always applied. The default path
 * (including an unpackaged `-dev` suffix already on `app`) is replaced only when the prefix changes it.
 */
export function applyResolvedChromiumProfile(
  app: ChromiumProfileApp,
  envUserData?: string,
  platform: NodeJS.Platform = process.platform
): string {
  const explicit = envUserData ? envUserData : ''
  const resolved = explicit || app.getPath('userData')
  const prefixed = chromiumProfilePath(resolved, platform)
  if (explicit || prefixed !== resolved) app.setPath('userData', prefixed)
  // After userData, including an unpackaged `-dev` suffix. Import time is too early: it would pin logs
  // to the unsuffixed profile. A missing logs directory is left for the file transport to prefix on write.
  try {
    const logs = app.getPath('logs')
    const prefixedLogs = chromiumProfilePath(logs, platform)
    if (prefixedLogs !== logs) app.setPath('logs', prefixedLogs)
  } catch {
    /* headless or not ready */
  }
  return prefixed
}
