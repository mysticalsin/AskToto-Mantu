import { fileURLToPath } from 'node:url'

/**
 * True when two URLs name the same document. `file:` URLs are compared by the file path they decode to, because
 * Node's `pathToFileURL` and Chromium percent-encode differently: Node writes `~` as `%7E`, Chromium keeps `~`, so a
 * path with an 8.3 short name (`C:\Users\LONGNA~1\...`) produced two different strings for one file and failed the
 * sender checks that compared them. Query and hash must match exactly; any other scheme is compared as a string.
 * Never throws: an unparsable URL is simply not the expected document.
 */
export function sameFileDocument(actual: string, expected: string): boolean {
  if (!actual || !expected) return false
  let a: URL
  let e: URL
  try {
    a = new URL(actual)
    e = new URL(expected)
  } catch {
    return false
  }
  if (a.protocol !== 'file:' || e.protocol !== 'file:') return actual === expected
  if (a.search !== e.search || a.hash !== e.hash) return false
  try {
    return fileURLToPath(a) === fileURLToPath(e)
  } catch {
    return false
  }
}

/** The URL without its query and hash, for windows whose document routes with `#/...` (the Intelligence dashboard).
 *  An unparsable URL comes back unchanged, and then fails sameFileDocument. */
export function stripQueryAndHash(url: string): string {
  try {
    const u = new URL(url)
    u.search = ''
    u.hash = ''
    return u.href
  } catch {
    return url
  }
}
