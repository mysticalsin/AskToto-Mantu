/**
 * Synchronous durable replace for the few writers that cannot await atomicSavedWrite.
 * The temp file and its directory are fsynced before the rename, and again after it.
 * A replacement of an existing file keeps a verified backup until the new bytes read back.
 */
import { randomBytes } from 'node:crypto'
import { closeSync, copyFileSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

function fsyncFd(path: string, flag: 'r' | 'r+'): void {
  const fd = openSync(path, flag)
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** fsync a file, then its directory on platforms that allow a directory descriptor. */
export function fsyncSyncFileAndDirectory(file: string, directory: string): void {
  fsyncFd(file, 'r+')
  if (process.platform === 'win32') return
  fsyncFd(directory, 'r')
}

function matches(path: string, expected: Buffer): boolean {
  try {
    return readFileSync(path).equals(expected)
  } catch {
    return false
  }
}

/**
 * Write `bytes` to a temp sibling, fsync the file and directory, check the bytes, then rename onto `dest`.
 * The destination is never truncated in place. A failed check deletes only the temp.
 */
export function writeSyncedExclusive(dest: string, bytes: Buffer): void {
  const tmp = `${dest}.${randomBytes(6).toString('hex')}.tmp`
  const directory = dirname(dest)
  try {
    writeFileSync(tmp, bytes, { mode: 0o600, flag: 'wx' })
    fsyncSyncFileAndDirectory(tmp, directory)
    if (!matches(tmp, bytes)) throw new Error('synced copy does not match')
    renameSync(tmp, dest)
    fsyncSyncFileAndDirectory(dest, directory)
  } catch (error) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    } catch {
      /* the original destination was not replaced */
    }
    throw error
  }
}

/**
 * Promote a temp that already holds `expected`. When `dest` exists, a synced backup is made first and
 * restored if the replacement does not read back. The only copy is never renamed away before that backup.
 */
export function fsyncSyncVerifiedBackup(tmp: string, dest: string, expected: Buffer): void {
  const directory = dirname(dest)
  fsyncSyncFileAndDirectory(tmp, directory)
  if (!matches(tmp, expected)) throw new Error('temporary copy does not match')
  const had = existsSync(dest)
  const backup = `${dest}.${randomBytes(4).toString('hex')}.rewrap-backup`
  if (had) {
    copyFileSync(dest, backup)
    fsyncSyncFileAndDirectory(backup, directory)
    if (!matches(backup, readFileSync(dest))) throw new Error('backup does not match the current file')
  }
  try {
    renameSync(tmp, dest)
    fsyncSyncFileAndDirectory(dest, directory)
    if (!matches(dest, expected)) throw new Error('replaced copy does not match')
  } catch (error) {
    if (had && existsSync(backup)) {
      try {
        renameSync(backup, dest)
        fsyncSyncFileAndDirectory(dest, directory)
      } catch {
        /* the backup stays beside the destination */
      }
    }
    throw error
  }
  if (had) {
    try {
      unlinkSync(backup)
    } catch {
      /* a leftover backup is a second copy, not a lost one */
    }
  }
}
