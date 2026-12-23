/**
 * Stage a file or folder the app is refused, on every platform. POSIX takes permission bits; Windows ignores them
 * when it deletes or reads, so there everyone is denied the right itself. Returns the way to give it back.
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, statSync } from 'node:fs'
import { join } from 'node:path'

const EVERYONE = '*S-1-1-0'

function icacls(...args: string[]): void {
  const exe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe')
  execFileSync(exe, args, { stdio: 'pipe', windowsHide: true, timeout: 8000 })
}

function refuse(path: string, posixMode: number, windowsRights: string): () => void {
  if (process.platform === 'win32') {
    icacls(path, '/deny', `${EVERYONE}:${windowsRights}`)
    return () => icacls(path, '/remove:d', EVERYONE)
  }
  const before = statSync(path).mode
  chmodSync(path, posixMode)
  return () => chmodSync(path, before)
}

/** Nothing in the folder can be removed (nor, on POSIX, added). */
export const refuseRemovalIn = (dir: string): (() => void) => refuse(dir, 0o500, '(OI)(CI)(D,DC)')

/** The file cannot be opened for reading. */
export const refuseReading = (file: string): (() => void) => refuse(file, 0o000, '(RD)')
