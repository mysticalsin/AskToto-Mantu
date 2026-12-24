/**
 * win-helper.ts: where Métis's own small Windows program is (native/win-helper), and whether this run still trusts it.
 *
 * It answers a few questions that otherwise each cost a PowerShell process. PowerShell stays the second way: the
 * first unexpected result for a job refuses the program for that job until Métis restarts. This module starts no
 * process; each caller keeps its own.
 */
import { join } from 'node:path'
import { app } from 'electron'
import { mainLog } from '../../logger'
import { findRepoRoot } from '../../mac-helper'
import { isHelperQuarantined } from '../../update/helper-quarantine'
import { knownToExist } from '../storage/known-files'

export type WinHelperJob = 'watch-frontmost' | 'watch-modifiers' | 'stat-attributes' | 'process-links' | 'battery'

/** Both watchers print their first look at once. Silent for this long, the program counts as stuck. */
export const WIN_HELPER_ANSWER_MS = 10_000

const refused = new Set<WinHelperJob>()

function winHelperPath(): string {
  // `app` is missing inside an Electron utility process: the lookup then misses and PowerShell does the job.
  const base = app?.isPackaged ? process.resourcesPath : join(findRepoRoot(__dirname), 'resources')
  return join(base, 'win-helper', 'metis-win-helper.exe')
}

/** How to start the program for a job, or null: not Windows, not in the package, held back after an update, or
 *  refused in this run. Never throws: a caller always has PowerShell left. */
export function winHelperSpec(
  job: WinHelperJob,
  args: readonly string[] = []
): { command: string; args: string[] } | null {
  if (process.platform !== 'win32' || refused.has(job)) return null
  try {
    if (isHelperQuarantined()) return null
    const command = winHelperPath()
    return knownToExist(command) ? { command, args: [job, ...args] } : null
  } catch {
    return null
  }
}

/** The program failed at this job: PowerShell does it until Métis restarts. Logged once per job.
 *  `reason` goes to the log: a code or a few fixed words, never a path or anything the program printed. */
export function refuseWinHelper(job: WinHelperJob, reason: string): void {
  if (refused.has(job)) return
  refused.add(job)
  mainLog.warn(`[win-helper] ${job}: ${reason}; PowerShell does this until Métis restarts`)
}
