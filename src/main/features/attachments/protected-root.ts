import { posix, win32 } from 'node:path'

/** Strip Windows extended-length and device prefixes (`\\?\`, `\\.\`, `\\?\UNC\`) so Win32 namespace
 *  aliases resolve to the same canonical path as the protected root. */
function stripWin32DevicePrefix(raw: string): string {
  const slashes = raw.replace(/\//g, '\\')
  if (/^\\\\[?.]\\unc\\/i.test(slashes)) return `\\\\${slashes.slice(8)}`
  if (/^\\\\[?.]\\/i.test(slashes)) return slashes.slice(4)
  return raw
}

/**
 * Boundary-safe "is this path the protected root or inside it" check (S-20). Both sides are normalised (resolved,
 * NFC, forward slashes on Windows) and lower-cased on macOS and Windows only, whose default file systems are
 * case-insensitive. A sibling such as `<root>-dev` never matches: the match needs the root plus a separator.
 */
export function createProtectedRootCheck(root: string, platform: NodeJS.Platform): (path: string) => boolean {
  const fold = platform === 'darwin' || platform === 'win32'
  const canonical = (path: string): string => {
    const resolved =
      platform === 'win32' ? win32.normalize(stripWin32DevicePrefix(path)).replace(/\\/g, '/') : posix.resolve(path)
    const nfc = resolved
      .normalize('NFC')
      .replace(/\/+/g, '/')
      .replace(/(.)\/$/, '$1')
    return fold ? nfc.toLowerCase() : nfc
  }
  const base = root === '' ? '' : canonical(root)
  return (path) => {
    if (base === '') return false
    const target = canonical(path)
    return target === base || target.startsWith(base.endsWith('/') ? base : `${base}/`)
  }
}
