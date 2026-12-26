import { rmSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Quit removes the spool folder synchronously from `will-quit`, which cannot wait for an async delete. A crash does not
 * run this hook; launch recovers that audio and only then deletes what it could not resume.
 */
export function removeMeetingAudioOnQuit(base: string): void {
  try {
    rmSync(join(base, 'meeting-audio'), { recursive: true, force: true })
  } catch {
    /* the launch sweep removes what is left */
  }
}
