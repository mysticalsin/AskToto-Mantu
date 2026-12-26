import type { EntityKind } from '@shared/brain'

/** Same rejection the brain IPC applies before it resolves a page path. */
function blockedPath(value: string): boolean {
  return value.includes('..') || value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const MAX_SLUG = 80
const MAX_PREVIEW = 400

/** Device names Windows cannot open, even with a .md suffix. */
const RESERVED = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9'
])

const FOLDER: Record<EntityKind, string> = {
  person: 'people',
  account: 'organizations',
  deal: 'projects'
}

/** Relative foundation page for one record. Null when the id must not be sent. */
export function recordSharePath(kind: EntityKind, id: string): string | null {
  const folder = FOLDER[kind]
  if (!folder || id.length === 0 || id.length > MAX_SLUG) return null
  if (!SLUG.test(id) || RESERVED.has(id)) return null
  const path = `${folder}/${id}.md`
  if (blockedPath(path) || path.includes('\\')) return null
  return path
}

export function parseShareView(raw: unknown): { ok: true; line: string } | { ok: false; error: string } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  if (rec.ok === true) {
    if (typeof rec.line !== 'string') return null
    return { ok: true, line: rec.line }
  }
  if (rec.ok !== false) return null
  const error = typeof rec.error === 'string' && rec.error.length > 0 ? rec.error : 'invalid'
  return { ok: false, error }
}

export function parseShareResult(raw: unknown): { ok: true } | { ok: false; error: string } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  if (rec.ok === true) return { ok: true }
  if (rec.ok !== false) return null
  const error = typeof rec.error === 'string' && rec.error.length > 0 ? rec.error : 'invalid'
  return { ok: false, error }
}

/** The preview is the text the user confirms. Blank, oversized, or spoofed text is not confirmable. */
export function acceptablePreviewLine(line: string): boolean {
  if (line.length === 0 || line.length > MAX_PREVIEW || line.trim().length === 0) return false
  for (let i = 0; i < line.length; i++) {
    const code = line.charCodeAt(i)
    const printable = code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127)
    if (!printable) return false
    const bidi = (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)
    if (bidi) return false
  }
  return true
}

type ShareWaiter = (ok: boolean) => void

const openShares = new Set<string>()
const shareWaiters = new Map<string, Set<ShareWaiter>>()

/** True while a share of this path has been sent and has not settled. */
export function shareOpen(path: string): boolean {
  return openShares.has(path)
}

/** Marks one path as sent. A second call is false until that send settles. */
export function beginShare(path: string): boolean {
  if (openShares.has(path)) return false
  openShares.add(path)
  return true
}

/** Closes the path and tells any later mount whether the send landed. */
export function endShare(path: string, ok: boolean): void {
  if (!openShares.delete(path)) return
  const waiting = shareWaiters.get(path)
  if (!waiting) return
  for (const fn of [...waiting]) fn(ok)
}

/** Listens until the in-flight share of this path settles. */
export function watchShare(path: string, fn: ShareWaiter): () => void {
  const waiting = shareWaiters.get(path) ?? new Set()
  waiting.add(fn)
  shareWaiters.set(path, waiting)
  return () => {
    waiting.delete(fn)
  }
}

/** Drops in-flight marks. Tests call this so a hung share cannot leak into the next case. */
export function resetShareFlights(): void {
  openShares.clear()
  shareWaiters.clear()
}
