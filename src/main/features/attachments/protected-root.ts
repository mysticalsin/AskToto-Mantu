import { posix, win32 } from 'node:path'

type Win32NamespaceResult = { resolved: true; path: string } | { resolved: false }

const WIN32_NAMESPACE_PREFIX = /^(?:\\\\[?.]|\\\?\?)\\/

/**
 * Unwrap Windows extended-length, device, and NT object-manager prefixes (`\\?\`, `\\.\`, `\??\`, and their
 * forward-slash spellings) when they resolve cleanly to a drive path (`X:\...`) or UNC share (`UNC\host\share`).
 * Unresolved device/NT paths (`\\?\Volume{GUID}\`, `\\?\GLOBALROOT\`, `\??\Device\...`, etc.) cannot be mapped
 * to a drive letter without OS resolution, so they return `{ resolved: false }` and callers fail closed.
 */
function unwrapWin32Namespace(raw: string): Win32NamespaceResult {
  const slashes = raw.replace(/\//g, '\\')
  if (!WIN32_NAMESPACE_PREFIX.test(slashes)) return { resolved: true, path: raw }
  const rest = slashes.slice(4)
  if (/^unc\\[^\\]+\\[^\\]+(?:\\|$)/i.test(rest)) return { resolved: true, path: `\\\\${rest.slice(4)}` }
  if (/^[a-z]:(?:\\|$)/i.test(rest)) return { resolved: true, path: rest }
  return { resolved: false }
}

/**
 * Boundary-safe "is this path the protected root or inside it" check (S-20). Both sides are normalised (resolved,
 * NFC, forward slashes on Windows) and lower-cased on macOS and Windows only, whose default file systems are
 * case-insensitive. A sibling such as `<root>-dev` never matches: the match needs the root plus a separator.
 *
 * Returns `true` when the path must be refused as protected (see `inspectFile` / `isProtectedPath`). On Windows,
 * any `\\?\`, `\\.\`, or `\??\` path that does not resolve cleanly to a drive or UNC share fails closed (`true`).
 */
export function createProtectedRootCheck(root: string, platform: NodeJS.Platform): (path: string) => boolean {
  const fold = platform === 'darwin' || platform === 'win32'
  const canonical = (path: string): string | null => {
    let input = path
    if (platform === 'win32') {
      const unwrapped = unwrapWin32Namespace(path)
      if (!unwrapped.resolved) return null
      input = unwrapped.path
    }
    const resolved = platform === 'win32' ? win32.normalize(input).replace(/\\/g, '/') : posix.resolve(input)
    const nfc = resolved
      .normalize('NFC')
      .replace(/\/+/g, '/')
      .replace(/(.)\/$/, '$1')
    return fold ? nfc.toLowerCase() : nfc
  }
  const base = root === '' ? '' : canonical(root)
  return (path) => {
    if (base === '') return false
    if (base === null) return true
    const target = canonical(path)
    if (target === null) return true
    return target === base || target.startsWith(base.endsWith('/') ? base : `${base}/`)
  }
}
