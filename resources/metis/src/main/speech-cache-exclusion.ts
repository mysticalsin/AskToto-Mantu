/**
 * Best-effort macOS Time Machine exclusion for multi-GB local speech model cache directories
 * (asr-models, speech-packs, whisper-models). Uses async fs checks only and delegates tmutil
 * invocation to src/main/infra/process/backup-exclusion.ts to respect FF-05a and FF-10.
 */
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  excludePathFromMacBackup,
  type BackupExclusionResult
} from './infra/process/backup-exclusion'

export const MODEL_CACHE_DIR_NAMES = ['asr-models', 'speech-packs', 'whisper-models'] as const

export interface ExcludeSpeechCachesOptions {
  userDataDir: string
  extraDirs?: readonly string[]
  platform?: NodeJS.Platform
  timeoutMs?: number
  excludePath?: (targetPath: string) => Promise<BackupExclusionResult>
}

export interface SpeechCacheExclusionSummary {
  platform: NodeJS.Platform
  results: BackupExclusionResult[]
  excludedCount: number
  alreadyExcludedCount: number
  skippedCount: number
  failedCount: number
}

/** Resolves the unique list of model cache directories under userDataDir plus any extra paths. */
export function resolveModelCacheDirs(userDataDir: string, extraDirs: readonly string[] = []): string[] {
  const dirs = new Set<string>()
  for (const name of MODEL_CACHE_DIR_NAMES) {
    dirs.add(join(userDataDir, name))
  }
  for (const extra of extraDirs) {
    if (extra.trim()) dirs.add(extra.trim())
  }
  return [...dirs]
}

async function isExistingDirectory(dirPath: string): Promise<boolean> {
  try {
    const info = await stat(dirPath)
    return info.isDirectory()
  } catch {
    return false
  }
}

/**
 * Excludes existing local model cache directories from macOS Time Machine backups.
 * Silently no-ops on non-macOS platforms, missing directories, or already excluded folders.
 */
export async function excludeSpeechCachesFromBackup(
  options: ExcludeSpeechCachesOptions
): Promise<SpeechCacheExclusionSummary> {
  const platform = options.platform ?? process.platform
  const dirs = resolveModelCacheDirs(options.userDataDir, options.extraDirs)
  const results: BackupExclusionResult[] = []

  if (platform !== 'darwin') {
    for (const dir of dirs) {
      results.push({ path: dir, status: 'skipped-platform' })
    }
    return {
      platform,
      results,
      excludedCount: 0,
      alreadyExcludedCount: 0,
      skippedCount: results.length,
      failedCount: 0
    }
  }

  const runExclude =
    options.excludePath ??
    ((targetPath: string) =>
      excludePathFromMacBackup(targetPath, {
        platform,
        timeoutMs: options.timeoutMs
      }))

  for (const dir of dirs) {
    if (!(await isExistingDirectory(dir))) {
      results.push({ path: dir, status: 'missing' })
      continue
    }
    try {
      results.push(await runExclude(dir))
    } catch (error) {
      results.push({
        path: dir,
        status: 'failed',
        reason: error instanceof Error ? error.message : String(error)
      })
    }
  }

  return {
    platform,
    results,
    excludedCount: results.filter((r) => r.status === 'excluded').length,
    alreadyExcludedCount: results.filter((r) => r.status === 'already-excluded').length,
    skippedCount: results.filter((r) => r.status === 'skipped-platform' || r.status === 'missing').length,
    failedCount: results.filter((r) => r.status === 'failed').length
  }
}
