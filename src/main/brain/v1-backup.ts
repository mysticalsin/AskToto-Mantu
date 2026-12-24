import { randomBytes } from 'node:crypto'
import { cpSync, existsSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { readSavedFile } from '../transcripts'
import { brainDir } from './brain-root'

// ── One-time backup before the first v2 write into a brain that still has v1 files ──────────────────
//
// Belt-and-suspenders for the migration above: before ANY v2-shaped entity file lands in a `.brain/`
// directory that currently holds v1 files, the whole directory is snapshotted to `.brain.backup-v1`
// once. Copies files exactly as they sit on disk (respects encryption — an encrypted file's ATKENC
// envelope is copied verbatim, never decrypted/re-encrypted). Memoized per brainDir so a long backfill
// (many sequential entity writes) only pays for the existence check once it knows the answer.
const backupHandled = new Set<string>()

function isV1EntityFile(path: string): boolean {
  try {
    const raw = JSON.parse(readSavedFile(path)) as { schema_version?: number }
    return raw.schema_version !== 2
  } catch {
    return true // unreadable/corrupt — can't prove it's v2, so err toward including it in the safety copy
  }
}

function brainHasV1Entities(settings: Settings): boolean {
  const root = brainDir(settings)
  for (const kind of ['person', 'account', 'deal'] as const) {
    const dir = join(root, 'entities', kind)
    if (!existsSync(dir)) continue
    for (const f of readdirSync(dir)) {
      if (f.endsWith('.json') && isV1EntityFile(join(dir, f))) return true
    }
  }
  return false
}

// Exported so corrections.ts's raw (schema-unchecked) tombstone writes get the same one-time v1 safety
// copy as writePerson/writeAccount/writeDeal below — a merge can tombstone an entity file in a brain
// that still has other not-yet-migrated v1 files sitting alongside it.
export function ensureV1Backup(settings: Settings): void {
  const root = brainDir(settings)
  if (backupHandled.has(root)) return
  const backup = `${root}.backup-v1`
  if (existsSync(backup)) {
    backupHandled.add(root) // a complete backup already exists (see the atomic tmp+rename below)
    return
  }
  if (!brainHasV1Entities(settings)) {
    backupHandled.add(root) // nothing to back up — also memoize, so this scan isn't repeated on every write
    return
  }
  // MI-2.5 Fix H: copy to a TEMP sibling dir first, then rename atomically into the final `.backup-v1`
  // name — mirrors writeSaved's own tmp+rename convention. This is what makes `existsSync(backup)` above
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
