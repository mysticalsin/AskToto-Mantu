/**
 * macOS Time Machine backup exclusion helper using /usr/bin/tmutil.
 * Lives under src/main/infra/process/ so child-process spawning stays inside the FF-10 boundary.
 */
import { execFileNoShellOutput } from './exec-file'

const TMUTIL_BIN = '/usr/bin/tmutil'
const DEFAULT_TMUTIL_TIMEOUT_MS = 5_000

export interface BackupExclusionResult {
  path: string
  status: 'excluded' | 'already-excluded' | 'skipped-platform' | 'missing' | 'failed'
  reason?: string
}

export type TmutilRunner = (
  args: readonly string[],
  timeoutMs: number
) => Promise<{ ok: boolean; stdout: string; stderr: string; error?: string }>

const defaultRunner: TmutilRunner = (args, timeoutMs) =>
  new Promise((resolve) => {
    execFileNoShellOutput(
      TMUTIL_BIN,
      args,
      { shell: false, timeout: timeoutMs, windowsHide: true },
      (error, stdout, stderr) => {
        resolve({
          ok: !error,
          stdout,
          stderr,
          ...(error ? { error: error.message } : {})
        })
      }
    )
  })

/** Returns true if Time Machine already excludes `targetPath`, false if included, or null if unknown. */
export async function checkTimeMachineExcluded(
  targetPath: string,
  timeoutMs = DEFAULT_TMUTIL_TIMEOUT_MS,
  runner: TmutilRunner = defaultRunner
): Promise<boolean | null> {
  const res = await runner(['isexcluded', targetPath], timeoutMs)
  if (!res.ok) return null
  if (res.stdout.includes('[Excluded]')) return true
  if (res.stdout.includes('[Included]')) return false
  return null
}

/** Runs `tmutil addexclusion <path>` with fixed argv and no shell. */
export async function addTimeMachineExclusion(
  targetPath: string,
  timeoutMs = DEFAULT_TMUTIL_TIMEOUT_MS,
  runner: TmutilRunner = defaultRunner
): Promise<{ ok: boolean; error?: string }> {
  const res = await runner(['addexclusion', targetPath], timeoutMs)
  if (res.ok) return { ok: true }
  return { ok: false, error: res.stderr.trim() || res.error || 'tmutil addexclusion failed' }
}

/**
 * Best-effort macOS Time Machine exclusion for a single path.
 * Silently no-ops on non-macOS platforms or when the path is already excluded.
 */
export async function excludePathFromMacBackup(
  targetPath: string,
  options: { platform?: NodeJS.Platform; timeoutMs?: number; runner?: TmutilRunner } = {}
): Promise<BackupExclusionResult> {
  const platform = options.platform ?? process.platform
  if (platform !== 'darwin') {
    return { path: targetPath, status: 'skipped-platform' }
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TMUTIL_TIMEOUT_MS
  const runner = options.runner ?? defaultRunner

  const alreadyExcluded = await checkTimeMachineExcluded(targetPath, timeoutMs, runner)
  if (alreadyExcluded === true) {
    return { path: targetPath, status: 'already-excluded' }
  }

  const added = await addTimeMachineExclusion(targetPath, timeoutMs, runner)
  if (added.ok) {
    return { path: targetPath, status: 'excluded' }
  }
  return { path: targetPath, status: 'failed', reason: added.error }
}
