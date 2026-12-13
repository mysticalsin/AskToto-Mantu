import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { excludePathFromMacBackup } from './infra/process/backup-exclusion'
import { excludeSpeechCachesFromBackup, MODEL_CACHE_DIR_NAMES } from './speech-cache-exclusion'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'metis-tmutil-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('excludePathFromMacBackup', () => {
  it('silently no-ops on non-macOS platforms without running tmutil', async () => {
    const runner = vi.fn()
    const res = await excludePathFromMacBackup('/tmp/models', { platform: 'win32', runner })
    expect(res).toEqual({ path: '/tmp/models', status: 'skipped-platform' })
    expect(runner).not.toHaveBeenCalled()
  })

  it('skips addexclusion when tmutil reports the directory is already excluded', async () => {
    const runner = vi.fn(async (args: readonly string[]) => {
      if (args[0] === 'isexcluded') return { ok: true, stdout: '[Excluded] /tmp/models\n', stderr: '' }
      return { ok: true, stdout: '', stderr: '' }
    })

    const res = await excludePathFromMacBackup('/tmp/models', { platform: 'darwin', runner })
    expect(res).toEqual({ path: '/tmp/models', status: 'already-excluded' })
    expect(runner).toHaveBeenCalledTimes(1)
    expect(runner).toHaveBeenCalledWith(['isexcluded', '/tmp/models'], 5_000)
  })

  it('calls addexclusion when path is currently included', async () => {
    const runner = vi.fn(async (args: readonly string[]) => {
      if (args[0] === 'isexcluded') return { ok: true, stdout: '[Included] /tmp/models\n', stderr: '' }
      return { ok: true, stdout: '', stderr: '' }
    })

    const res = await excludePathFromMacBackup('/tmp/models', { platform: 'darwin', runner })
    expect(res).toEqual({ path: '/tmp/models', status: 'excluded' })
    expect(runner).toHaveBeenNthCalledWith(1, ['isexcluded', '/tmp/models'], 5_000)
    expect(runner).toHaveBeenNthCalledWith(2, ['addexclusion', '/tmp/models'], 5_000)
  })
})

describe('excludeSpeechCachesFromBackup', () => {
  it('excludes existing model cache folders on macOS and reports missing folders cleanly', async () => {
    const userData = await makeTempDir()
    await mkdir(join(userData, 'asr-models'), { recursive: true })
    await mkdir(join(userData, 'speech-packs'), { recursive: true })
    // whisper-models intentionally absent

    const excludePath = vi.fn(async (targetPath: string) => ({
      path: targetPath,
      status: targetPath.endsWith('asr-models') ? ('already-excluded' as const) : ('excluded' as const)
    }))

    const summary = await excludeSpeechCachesFromBackup({
      userDataDir: userData,
      platform: 'darwin',
      excludePath
    })

    expect(MODEL_CACHE_DIR_NAMES).toEqual(['asr-models', 'speech-packs', 'whisper-models'])
    expect(excludePath).toHaveBeenCalledTimes(2)
    expect(summary.excludedCount).toBe(1)
    expect(summary.alreadyExcludedCount).toBe(1)
    expect(summary.skippedCount).toBe(1)
    expect(summary.failedCount).toBe(0)
  })

  it('silently skips all directories on non-macOS platforms', async () => {
    const userData = await makeTempDir()
    const excludePath = vi.fn()
    const summary = await excludeSpeechCachesFromBackup({
      userDataDir: userData,
      platform: 'linux',
      excludePath
    })

    expect(excludePath).not.toHaveBeenCalled()
    expect(summary.skippedCount).toBe(3)
    expect(summary.excludedCount).toBe(0)
  })
})
