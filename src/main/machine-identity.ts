import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, linkSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'

type StoredId = { kind: 'valid'; id: string } | { kind: 'missing' | 'empty' | 'invalid' | 'unreadable' }
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const REPAIR_WAIT = new Int32Array(new SharedArrayBuffer(4))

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

function repairOwnerStatus(raw: string): 'gone' | 'busy' | 'unknown' {
  try {
    const owner: unknown = JSON.parse(raw)
    if (!owner || typeof owner !== 'object') return 'unknown'
    const { pid, createdAt } = owner as { pid?: unknown; createdAt?: unknown }
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return 'unknown'
    if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return 'unknown'
    try {
      process.kill(pid, 0)
      return 'busy'
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH' && Date.now() - createdAt >= 5_000
        ? 'gone' : 'unknown'
    }
  } catch {
    return 'unknown'
  }
}

type RepairLock = { release: () => void } | { busy: boolean }

// Older releases repair a zero-byte canonical file while holding this exact lock. A sidecar
// created outside that lock can race their rename and burn a second licence seat on upgrade.
function acquireLegacyRepairLock(path: string): RepairLock {
  const lockPath = `${path}.lock`
  const recoveryPath = `${lockPath}.recover`
  const owner = JSON.stringify({ pid: process.pid, createdAt: Date.now() })
  const staged = `${lockPath}.${randomUUID()}.tmp`
  let stagedFile: number | null = null
  let recoveryFile: number | null = null
  try {
    stagedFile = openSync(staged, 'wx', 0o600)
    writeFileSync(stagedFile, owner)
    fsyncSync(stagedFile)
    closeSync(stagedFile)
    stagedFile = null
    try {
      linkSync(staged, lockPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return { busy: false }
      // Never remove an unknown or live gate. If a prior recovery process crashed leaving
      // .recover behind, the identity is unavailable until that ambiguous state is resolved.
      recoveryFile = openSync(recoveryPath, 'wx', 0o600)
      const previous = readFileSync(lockPath, 'utf8')
      const status = repairOwnerStatus(previous)
      if (status !== 'gone') return { busy: status === 'busy' }
      if (readFileSync(lockPath, 'utf8') !== previous) return { busy: false }
      rmSync(lockPath)
      linkSync(staged, lockPath)
    }
    return { release: () => {
      try { if (readFileSync(lockPath, 'utf8') === owner) rmSync(lockPath) }
      catch { /* fail closed if ownership changed */ }
    } }
  } catch {
    return { busy: false }
  } finally {
    if (stagedFile !== null) try { closeSync(stagedFile) } catch { /* best effort */ }
    try { rmSync(staged, { force: true }) } catch { /* an orphan staged owner is ignored */ }
    if (recoveryFile !== null) {
      try { closeSync(recoveryFile) } catch { /* best effort */ }
      try { rmSync(recoveryPath) } catch { /* fail closed on a stranded recovery gate */ }
    }
  }
}

function repairEmptyCanonical(path: string, id: string): { id: string | null; busy: boolean } {
  const lock = acquireLegacyRepairLock(path)
  if (!('release' in lock)) return { id: null, busy: lock.busy }
  const staged = `${path}.${randomUUID()}.tmp`
  let file: number | null = null
  try {
    const existing = readStoredId(path)
    if (existing.kind === 'valid') return { id: existing.id, busy: false }
    if (existing.kind !== 'empty') return { id: null, busy: false }
    file = openSync(staged, 'wx', 0o600)
    writeFileSync(file, id)
    fsyncSync(file)
    closeSync(file)
    file = null
    // Both generations hold .lock before replacing this file. The old binary will adopt this
    // same complete ID, and a crash before rename leaves only an ignored staged file.
    if (readStoredId(path).kind !== 'empty') return { id: null, busy: false }
    renameSync(staged, path)
    const published = readStoredId(path)
    return { id: published.kind === 'valid' ? published.id : null, busy: false }
  } catch {
    return { id: null, busy: false }
  } finally {
    if (file !== null) try { closeSync(file) } catch { /* best effort */ }
    try { rmSync(staged, { force: true }) } catch { /* an orphan staged file is ignored */ }
    lock.release()
  }
}

function repairOrAdoptCanonical(path: string, id: string): string | null {
  // Repair is exceptional (a previous crash left a zero-byte file). Give another process a
  // bounded chance to finish its atomic rename before reporting identity unavailable. This
  // never bypasses a live/ambiguous legacy lock and never invents a competing sidecar.
  for (let attempt = 0; attempt < 10; attempt++) {
    const result = repairEmptyCanonical(path, id)
    if (result.id) return result.id
    const current = readStoredId(path)
    if (current.kind === 'valid') return current.id
    if (current.kind !== 'empty') return null
    if (!result.busy) return null
    if (attempt < 9) Atomics.wait(REPAIR_WAIT, 0, 0, 10)
  }
  return null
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

/** Read or atomically publish one per-install ID, including under the legacy repair lock. */
export function loadMachineIdentity(path: string, candidate: string): string | null {
  if (!UUID_V4.test(candidate)) return null
  const stablePath = `${path}.stable`
  for (let attempt = 0; attempt < 2; attempt++) {
    const stable = readStoredId(stablePath)
    if (stable.kind === 'valid') {
      const canonical = readStoredId(path)
      if (canonical.kind === 'valid') return canonical.id === stable.id ? stable.id : null
      if (canonical.kind === 'empty') return repairOrAdoptCanonical(path, stable.id) === stable.id ? stable.id : null
      if (canonical.kind !== 'missing') return null
      publishCompleteId(path, stable.id)
      continue
    }
    if (stable.kind !== 'missing') return null

    const canonical = readStoredId(path)
    if (canonical.kind === 'valid') return canonical.id
    if (canonical.kind !== 'missing' && canonical.kind !== 'empty') return null
    if (canonical.kind === 'empty') return repairOrAdoptCanonical(path, candidate)
    publishCompleteId(path, candidate)
  }
  const stable = readStoredId(stablePath)
  if (stable.kind === 'valid') {
    const canonical = readStoredId(path)
    return canonical.kind === 'valid' && canonical.id === stable.id ? stable.id : null
  }
  if (stable.kind !== 'missing') return null
  const canonical = readStoredId(path)
  return canonical.kind === 'valid' ? canonical.id : null
}
