/**
 * Replace a file by writing a temp sibling, fsyncing that descriptor, then renaming.
 * A crash before rename leaves the previous file in place. Directory fsync is skipped on
 * Windows and ignores EINVAL and EPERM where the platform cannot fsync a directory.
 */
import * as fs from 'node:fs'
import { dirname } from 'node:path'

const DIRECTORY_FSYNC_UNSUPPORTED = new Set(['EINVAL', 'EPERM'])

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

function defaultFs(): DurableWriteFs {
  // Bound when the write runs, so a test that replaces node:fs is the implementation that runs.
  const openFile = fs.openSync
  const writeFile = fs.writeSync
  const syncFile = fs.fsyncSync
  const closeFile = fs.closeSync
  const renameFile = fs.renameSync
  const removeFile = fs.unlinkSync
  return {
    openSync: (path, flags, mode) => openFile(path, flags, mode),
    writeSync: (fd, buffer, offset, length) => writeFile(fd, buffer, offset, length),
    fsyncSync: (fd) => {
      syncFile(fd)
    },
    closeSync: (fd) => closeFile(fd),
    renameSync: (from, to) => renameFile(from, to),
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
