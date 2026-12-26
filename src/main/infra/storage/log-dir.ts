import { mkdirSync } from 'node:fs'

/**
 * Recreate a log directory before a synchronous append. electron-log creates a path once and then
 * trusts it, so a profile whose logs folder was removed while the app is running would drop the line.
 */
export function ensureLogDir(dir: string): void {
  mkdirSync(dir, { recursive: true })
}
