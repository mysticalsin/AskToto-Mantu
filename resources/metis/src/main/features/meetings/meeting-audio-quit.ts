import { rmSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Quit: nothing may outlive the process that cannot be used again (no pass resumes after a restart), so the spool folder is
 * removed synchronously from `will-quit`, which cannot wait for an async delete. A crash is covered by the launch sweep.
 */
export function removeMeetingAudioOnQuit(base: string): void {
  try {
    rmSync(join(base, 'meeting-audio'), { recursive: true, force: true })
  } catch {
    /* the launch sweep removes what is left */
  }
}
