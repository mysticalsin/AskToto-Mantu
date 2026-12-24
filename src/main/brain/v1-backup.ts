import { randomBytes } from 'node:crypto'
import { cpSync, existsSync, renameSync, rmSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { MemoryClosedError } from '../memory-partition/memory-access'
import { decodeSavedResult } from '../transcripts'
import { brainDir } from './brain-root'
import { holdStore } from './hold-store'

// ── One-time backup before the first v2 write into a brain that still has v1 files ──────────────────
//
// Belt-and-suspenders for the migration above: before ANY v2-shaped entity file lands in a `.brain/`
// directory that currently holds v1 files, the whole directory is snapshotted to `.brain.backup-v1`
// once. Copies files exactly as they sit on disk (respects encryption — an encrypted file's ATKENC
// envelope is copied verbatim, never decrypted/re-encrypted). Memoized per brainDir so a long backfill
// (many sequential entity writes) only pays for the existence check once it knows the answer.
const backupHandled = new Set<string>()
const turns = new Map<string, Promise<void>>()

const gone = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT'

async function isV1EntityFile(path: string): Promise<boolean> {
  try {
    const decoded = decodeSavedResult(await readFile(path))
    if (!decoded.ok) return true
    return (JSON.parse(decoded.text) as { schema_version?: number }).schema_version !== 2
  } catch {
    return true // unreadable/corrupt — can't prove it's v2, so err toward including it in the safety copy
  }
}

/** One file after another, none holding the main process: a big store on a slow disk takes seconds. */
async function brainHasV1Entities(root: string): Promise<boolean> {
  for (const kind of ['person', 'account', 'deal'] as const) {
    const dir = join(root, 'entities', kind)
    let names: string[]
    try {
      names = await readdir(dir)
    } catch (error) {
      if (gone(error)) continue
      return true // a folder that cannot be listed may hold old files
    }
    for (const f of names) {
      if (f.endsWith('.json') && (await isV1EntityFile(join(dir, f)))) return true
    }
  }
  return false
}

// Exported so corrections.ts's raw (schema-unchecked) tombstone writes get the same one-time v1 safety
// copy as writePerson/writeAccount/writeDeal below — a merge can tombstone an entity file in a brain
// that still has other not-yet-migrated v1 files sitting alongside it.
export function ensureV1Backup<T>(settings: Settings, write: () => Promise<T>): Promise<T> {
  const root = brainDir(settings)
  const stillOpen = holdStore()
  // One entity write at a time, in the order they were started: nothing orders two writes to one file once both are
  // under way, and none may land before the one scan and copy have finished.
  const turn = (turns.get(root) ?? Promise.resolve())
    .then(() => backupOnce(root))
    .then(() => {
      // The owner or the store changed while this waited: the entity in hand belongs to neither.
      if (!stillOpen()) throw new MemoryClosedError('stale')
      return write()
    })
  turns.set(
    root,
    turn.then(
      () => undefined,
      () => undefined
    )
  )
  return turn
}

async function backupOnce(root: string): Promise<void> {
  if (backupHandled.has(root)) return
  const backup = `${root}.backup-v1`
  const there = await stat(backup).then(
    () => true,
    () => false
  )
  if (there) {
    backupHandled.add(root) // a complete backup already exists (see the atomic tmp+rename below)
    return
  }
  if (!(await brainHasV1Entities(root))) {
    backupHandled.add(root) // nothing to back up — also memoize, so this scan isn't repeated on every write
    return
  }
  // MI-2.5 Fix H: copy to a TEMP sibling dir first, then rename atomically into the final `.backup-v1`
  // name — mirrors writeSaved's own tmp+rename convention. This is what makes finding `.backup-v1` above
  // a trustworthy "the backup is complete" signal: a cpSync that throws partway (a dataless OneDrive
  // Files-On-Demand placeholder, an AV lock) never leaves anything at the FINAL name, so the next write's
  // retry sees no backup and tries again from scratch — instead of the pre-fix bug, where a half-copied
  // `.backup-v1` DIRECTORY already existing at the final name was silently treated as "done", hiding an
  // incomplete safety copy forever (backupHandled was also marked BEFORE the attempt, compounding it).
  const tmp = `${backup}.tmp-${randomBytes(6).toString('hex')}`
  try {
    cpSync(root, tmp, { recursive: true })
    renameSync(tmp, backup)
    backupHandled.add(root) // memoize success only now — never before the backup is verifiably complete
  } catch (e) {
    try {
      if (existsSync(tmp)) rmSync(tmp, { recursive: true, force: true }) // no orphaned partial copy left behind
    } catch {
      /* best-effort cleanup of the failed partial copy */
    }
    console.warn(
      '[brain] could not create .brain.backup-v1 safety copy before v2 migration — will retry on the next write:',
      e
    )
    // Deliberately NOT memoized and NOT re-thrown: a v1 safety net failing must not permanently block
    // every future correction/entity write until a human intervenes (a hard-refuse would do exactly
    // that, since OneDrive/AV holds are often transient) — the next write's own ensureV1Backup call
    // retries the copy from scratch instead.
  }
}
