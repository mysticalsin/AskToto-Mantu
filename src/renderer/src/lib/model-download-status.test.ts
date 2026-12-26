import { describe, expect, it } from 'vitest'
import type { SpeechBackupSnapshot } from '@shared/speech-pack'
import { modelDownloadStatus } from './model-download-status'

function backup(state: SpeechBackupSnapshot['state'], bytesDone = 0, bytesTotal = 0): SpeechBackupSnapshot {
  return { state, bytesDone, bytesTotal, nextAttemptAt: null } as SpeechBackupSnapshot
}

describe('modelDownloadStatus', () => {
  // LISTEN-AC-19
  it('says "Downloading AI models…" with the real percent while the backup downloads', () => {
    expect(modelDownloadStatus(backup('downloading', 335_000_000, 670_000_000))).toEqual({
      caption: 'Downloading AI models…',
      percent: 50
    })
  })

  it('shows no percent before any byte is known, and never 100 before it is checked', () => {
    expect(modelDownloadStatus(backup('downloading', 0, 0))).toEqual({ caption: 'Downloading AI models…', percent: null })
    expect(modelDownloadStatus(backup('downloading', 670, 670))?.percent).toBe(99)
  })

  // LISTEN-AC-20
  it('says "Checking AI models…" while verifying and nothing in any other state', () => {
    expect(modelDownloadStatus(backup('verifying', 670, 670))).toEqual({ caption: 'Checking AI models…', percent: null })
    for (const state of ['not-applicable', 'waiting', 'ready', 'off', 'blocked-by-policy', 'failed', 'retrying'] as const) {
      expect(modelDownloadStatus(backup(state))).toBeNull()
    }
    expect(modelDownloadStatus(undefined)).toBeNull()
  })
})
