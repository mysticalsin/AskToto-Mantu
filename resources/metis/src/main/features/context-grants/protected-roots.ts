/**
 * Whether `path` is a protected root or inside one (S-20). The comparison is on canonical, case-folded paths with one
 * separator style: macOS and Windows file systems are case-insensitive, so `…/APPLICATION SUPPORT/asktoto` must not
 * slip past a prefix check written in the root's own case. Folding on a case-sensitive file system can only refuse
 * more, never less.
 */
const canonical = (path: string): string =>
  path.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '').toLowerCase()

export function isUnderProtectedRoot(path: string, roots: readonly string[]): boolean {
  const target = canonical(path)
  return roots.some((root) => {
    const base = canonical(root)
    return base !== '' && (target === base || target.startsWith(`${base}/`))
  })
}
