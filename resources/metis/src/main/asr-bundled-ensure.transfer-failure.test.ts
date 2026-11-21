import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const paths = vi.hoisted(() => ({ resources: '', userData: '' }))
const transfer = vi.hoisted(() => ({ progress: 0.3, failure: new Error('socket hang up') }))

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => paths.userData },
  net: { fetch: vi.fn() }
}))
vi.mock('./logger', () => ({ mainLog: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('./asr-pinned-download', () => ({
  downloadPinnedComponent: async (options: { onProgress?: (fraction: number) => void }) => {
    options.onProgress?.(transfer.progress)
    throw transfer.failure
  }
}))

import {
  asrAssetsStatusSnapshot,
  ensureParakeetAssets,
  ensureWhisperFloorAssets,
  resetAsrEnsureStateForTests,
  setAsrEnsureTestHooks
} from './asr-bundled-ensure'

describe('a failed transcription-file transfer', () => {
  beforeEach(() => {
    paths.resources = mkdtempSync(join(tmpdir(), 'metis-asr-res-'))
    paths.userData = mkdtempSync(join(tmpdir(), 'metis-asr-ud-'))
    setAsrEnsureTestHooks({ bundledResourceRoot: () => paths.resources })
    resetAsrEnsureStateForTests()
  })

  afterEach(() => {
    setAsrEnsureTestHooks(null)
    rmSync(paths.resources, { recursive: true, force: true })
    rmSync(paths.userData, { recursive: true, force: true })
  })

  it('shows the failure and Try again, not Getting, after the Whisper floor transfer throws', async () => {
    await expect(ensureWhisperFloorAssets()).rejects.toThrow()
    const snap = await asrAssetsStatusSnapshot()
    expect(snap.status).toBe('error')
    expect(snap.error).toBeTruthy()
  })

  it('shows the failure, not Getting, after the Parakeet transfer throws', async () => {
    await expect(ensureParakeetAssets()).rejects.toThrow()
    const snap = await asrAssetsStatusSnapshot()
    expect(snap.status).toBe('error')
    expect(snap.error).toBeTruthy()
  })
})
