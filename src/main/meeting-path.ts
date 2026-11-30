import { posix } from 'node:path'

const BOOKKEEPING = new Set(['index.md', 'readme.md'])

/**
 * Constrain a renderer-supplied meeting file name to a single .md basename inside the meetings folder.
 *
 * `posix.basename()` is the traversal guard (POSIX and Windows separators). Bookkeeping files this folder
 * regenerates itself (`index.md`, `README.md`) are never a meeting. Empty / non-.md names are refused.
 */
export function safeMeetingBasename(file: unknown): string | null {
  // Node's host basename() strips `C:` on Windows while keeping it on POSIX; normalize `\` to `/`
  // and use posix.basename() so Linux CI, macOS, and Windows evaluate identical basenames.
  const safeName = posix.basename(String(file ?? '').replace(/\\/g, '/'))
  if (!safeName || safeName === '.' || safeName === '..' || safeName === '.md') return null
  if (/^[a-z]:/i.test(safeName)) return null
  if (!safeName.endsWith('.md')) return null
  if (BOOKKEEPING.has(safeName.toLowerCase())) return null
  if (safeName.includes('\0')) return null
  return safeName
}
