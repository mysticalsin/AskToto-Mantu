/**
 * Replace a file by writing a temp sibling, fsyncing that descriptor, then renaming.
 * A crash before rename leaves the previous file in place. Directory fsync is skipped on
 * Windows and ignores EINVAL and EPERM where the platform cannot fsync a directory.
 */
import * as fs from 'node:fs'
import { open, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'

const DIRECTORY_FSYNC_UNSUPPORTED = new Set(['EINVAL', 'EPERM'])

// Windows refuses a rename while an antivirus or a sync client still holds the file, or a file inside the
// folder. That hold ends within a moment; failing at once loses a save or a finished download.
const HELD_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])
// The synchronous waits stop the main thread, so together they stay under what a person notices (50 ms). Work that
// can wait longer, such as putting a finished download in place, uses `renameWhenFree`.
const SYNC_WAITS_MS = [5, 10, 15, 20]
const ASYNC_WAITS_MS = [50, 100, 200, 400, 800, 1600, 3200]

function isHeld(error: unknown): boolean {
  return process.platform === 'win32' && HELD_CODES.has(errnoCode(error))
}

/** `renameSync` that waits out a brief Windows hold. */
export function renameWhenFreeSync(from: string, to: string): void {
  // Bound per call, like defaultFs below, so a test that replaces node:fs is what runs.
  const renameFile = fs.renameSync
  for (let attempt = 0; ; attempt++) {
    try {
      renameFile(from, to)
      return
    } catch (error) {
      if (attempt >= SYNC_WAITS_MS.length || !isHeld(error)) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SYNC_WAITS_MS[attempt])
    }
  }
}

/**
 * `rename` that waits out a brief Windows hold without stopping the main thread. With `stillWanted` (it throws to
 * give up) each attempt is that check and the rename in one turn, so a removal cannot slip between them.
 */
export async function renameWhenFree(from: string, to: string, stillWanted?: () => void): Promise<void> {
  const renameNow = fs.renameSync
  for (let attempt = 0; ; attempt++) {
    try {
      if (stillWanted) {
        stillWanted()
        renameNow(from, to)
      } else await rename(from, to)
      return
    } catch (error) {
      if (attempt >= ASYNC_WAITS_MS.length || !isHeld(error)) throw error
      await new Promise((resolve) => setTimeout(resolve, ASYNC_WAITS_MS[attempt]))
    }
  }
}

export interface DurableWriteFs {
  openSync: (path: string, flags: string, mode?: number) => number
  writeSync: (fd: number, buffer: Buffer, offset: number, length: number) => number
  fsyncSync: (fd: number) => void
  closeSync: (fd: number) => void
  renameSync: (from: string, to: string) => void
  unlinkSync: (path: string) => void
}

function errnoCode(error: unknown): string {
  if (typeof error !== 'object' || error === null || !('code' in error)) return ''
  const code = error.code
  return typeof code === 'string' ? code : ''
}

export function defaultFs(renameSync: DurableWriteFs['renameSync'] = renameWhenFreeSync): DurableWriteFs {
  // Bound when the write runs, so a test that replaces node:fs is the implementation that runs.
  const openFile = fs.openSync
  const writeFile = fs.writeSync
  const syncFile = fs.fsyncSync
  const closeFile = fs.closeSync
  const removeFile = fs.unlinkSync
  return {
    openSync: (path, flags, mode) => openFile(path, flags, mode),
    writeSync: (fd, buffer, offset, length) => writeFile(fd, buffer, offset, length),
    fsyncSync: (fd) => {
      syncFile(fd)
    },
    closeSync: (fd) => closeFile(fd),
    renameSync,
    unlinkSync: (path) => removeFile(path)
  }
}

function fsyncDirectory(directory: string, io: DurableWriteFs): void {
  if (process.platform === 'win32') return
  let fd: number | undefined
  try {
    fd = io.openSync(directory, 'r')
    io.fsyncSync(fd)
  } catch (error) {
    if (DIRECTORY_FSYNC_UNSUPPORTED.has(errnoCode(error))) return
    throw error
  } finally {
    if (fd !== undefined) {
      try {
        io.closeSync(fd)
      } catch {
        /* The replacement is already committed. Closing the directory must not hide that. */
      }
    }
  }
}

async function syncDirectory(path: string): Promise<void> {
  if (process.platform === 'win32') return
  const directory = await open(path, 'r')
  try {
    await directory.sync()
  } catch (error) {
    if (!DIRECTORY_FSYNC_UNSUPPORTED.has(errnoCode(error))) throw error
  } finally {
    await directory.close()
  }
}

/**
 * `writeFileDurableSync` without holding the main thread. `tmp` is this write's own temporary file, and `stillWanted`
 * is asked right before the rename. When it says no, `path` stays as it is. Returns whether `path` was replaced.
 */
export async function writeFileDurable(
  path: string,
  tmp: string,
  bytes: Buffer,
  mode: number,
  stillWanted: () => boolean
): Promise<boolean> {
  let replaced = false
  try {
    const file = await open(tmp, 'w', mode)
    try {
      await file.writeFile(bytes)
      await file.sync()
    } finally {
      await file.close()
    }
    if (stillWanted()) {
      await rename(tmp, path)
      replaced = true
    }
  } finally {
    if (!replaced) await rm(tmp, { force: true }).catch(() => undefined)
  }
  if (replaced) await syncDirectory(dirname(path))
  return replaced
}

export function writeFileDurableSync(
  path: string,
  data: Buffer | string,
  mode: number,
  io: DurableWriteFs = defaultFs()
): void {
  const tmp = `${path}.tmp`
  const bytes = typeof data === 'string' ? Buffer.from(data) : data
  let fd: number | undefined
  let renamed = false
  try {
    fd = io.openSync(tmp, 'w', mode)
    let offset = 0
    while (offset < bytes.length) {
      const written = io.writeSync(fd, bytes, offset, bytes.length - offset)
      if (written <= 0) throw new Error('Durable write made no progress.')
      offset += written
    }
    io.fsyncSync(fd)
    io.closeSync(fd)
    fd = undefined
    io.renameSync(tmp, path)
    renamed = true
    fsyncDirectory(dirname(path), io)
  } catch (error) {
    if (fd !== undefined) {
      try {
        io.closeSync(fd)
      } catch {
        /* Keep the original failure. */
      }
    }
    if (!renamed) {
      try {
        io.unlinkSync(tmp)
      } catch {
        /* The temp file may never have been created. */
      }
    }
    throw error
  }
}
