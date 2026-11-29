import { posix, win32 } from 'node:path'

/**
 * Boundary-safe "is this path the protected root or inside it" check (S-20). Both sides are normalised (resolved,
 * NFC, forward slashes on Windows) and lower-cased on macOS and Windows only, whose default file systems are
 * case-insensitive. A sibling such as `<root>-dev` never matches: the match needs the root plus a separator.
 */
export function createProtectedRootCheck(root: string, platform: NodeJS.Platform): (path: string) => boolean {
  const fold = platform === 'darwin' || platform === 'win32'
  const stripWinPrefix = (value: string): string => {
    const slashed = value.replace(/\\/g, '/')
    if (/^\/\/\?\/unc\//i.test(slashed)) return `//${slashed.slice(8)}`
    if (/^\/\/[?.]\//.test(slashed)) return slashed.slice(4)
    return value
  }
  const canonical = (path: string): string => {
    const resolved =
      platform === 'win32' ? win32.normalize(stripWinPrefix(path)).replace(/\\/g, '/') : posix.resolve(path)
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
