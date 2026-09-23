import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, linkSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

type StoredId = { kind: 'valid'; id: string } | { kind: 'missing' | 'empty' | 'invalid' | 'unreadable' }
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function readStoredId(path: string): StoredId {
  let bytes: Buffer
  try {
    bytes = readFileSync(path)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'missing' } : { kind: 'unreadable' }
  }
  if (bytes.length === 0) return { kind: 'empty' }
  // Every shipped writer generated a v4 UUID. Reject partial or binary writes, not just zero bytes:
  // promoting a truncated old ID would create a different licence seat after a crash.
  if (bytes.length > 64) return { kind: 'invalid' }
  let id: string
  try {
    id = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim()
  } catch {
    return { kind: 'invalid' }
  }
  if (!id) return { kind: 'invalid' }
  return UUID_V4.test(id) ? { kind: 'valid', id } : { kind: 'invalid' }
}

function oldRepairOwnerIsGone(path: string): boolean {
  let raw: string
  try {
    raw = readFileSync(`${path}.lock`, 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
  try {
    const owner: unknown = JSON.parse(raw)
    if (!owner || typeof owner !== 'object') return false
    const { pid, createdAt } = owner as { pid?: unknown; createdAt?: unknown }
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return false
    if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return false
    if (Date.now() - createdAt < 5_000) return false
    try {
      process.kill(pid, 0)
      return false
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH'
    }
  } catch {
    return false
  }
}

function publishCompleteId(path: string, id: string): void {
  const staged = `${path}.${randomUUID()}.tmp`
  let file: number | null = null
  try {
    file = openSync(staged, 'wx', 0o600)
    writeFileSync(file, id)
    fsyncSync(file)
    closeSync(file)
    file = null
    // Hard-link is a no-overwrite, atomic publication on the same filesystem. A crash before this
    // leaves only an ignored .tmp; a crash after this leaves a fully-written canonical or sidecar ID.
    linkSync(staged, path)
  } catch {
    // EEXIST means another process published first. Every other failure also fails closed below.
  } finally {
    if (file !== null) try { closeSync(file) } catch { /* best effort */ }
    try { rmSync(staged, { force: true }) } catch { /* an orphan .tmp is never read as an identity */ }
  }
}

/** Read or atomically publish one per-install ID. A zero-byte legacy canonical file is never
 * overwritten: a stable sidecar wins without deleting a crashed recovery gate or a live lock. */
export function loadMachineIdentity(path: string, candidate: string): string | null {
  if (!UUID_V4.test(candidate)) return null
  const stablePath = `${path}.stable`
  for (let attempt = 0; attempt < 2; attempt++) {
    const stable = readStoredId(stablePath)
    if (stable.kind === 'valid') return stable.id
    if (stable.kind !== 'missing') return null

    const canonical = readStoredId(path)
    if (canonical.kind === 'valid') return canonical.id
    if (canonical.kind !== 'missing' && canonical.kind !== 'empty') return null
    if (!oldRepairOwnerIsGone(path)) return null

    publishCompleteId(canonical.kind === 'missing' ? path : stablePath, candidate)
  }
  const stable = readStoredId(stablePath)
  if (stable.kind === 'valid') return stable.id
  if (stable.kind !== 'missing') return null
  const canonical = readStoredId(path)
  return canonical.kind === 'valid' ? canonical.id : null
}
