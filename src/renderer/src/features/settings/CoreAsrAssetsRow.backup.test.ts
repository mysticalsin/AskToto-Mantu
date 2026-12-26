import { describe, expect, it } from 'vitest'
import type { AsrAssetsStatus } from '@shared/ipc'
import type { SpeechBackupSnapshot } from '@shared/speech-pack'
import { coreAsrAssetsView } from './CoreAsrAssetsRow'

const missing: AsrAssetsStatus = {
  ready: false,
  status: 'error',
  progress: 0,
  label: "The on-device speech backup isn't available. Métis retries automatically.",
  error: "The on-device speech backup isn't available. Métis retries automatically.",
  reason: 'lean-pack-not-installed'
}
const backup = (state: SpeechBackupSnapshot['state'], done = 0): SpeechBackupSnapshot => ({
  state,
  bytesDone: done,
  bytesTotal: 100,
  nextAttemptAt: null
})

describe('Transcription files and the on-device backup row tell one story', () => {
  it('a ready backup means ready files, never "isn\'t available"', () => {
    const view = coreAsrAssetsView(missing, backup('ready', 100))
    expect(view.state).toBe('ready')
    expect(view.detail).not.toMatch(/isn't available/)
  })
  it('a downloading backup shows progress instead of a missing message', () => {
    const view = coreAsrAssetsView(missing, backup('downloading', 40))
    expect(view.state).toBe('downloading')
    expect(view.progress).toBeCloseTo(0.4)
  })
  it('without a backup row, or with a failed one, the main-process verdict stands', () => {
    expect(coreAsrAssetsView(missing).state).toBe('error')
    expect(coreAsrAssetsView(missing, backup('failed')).state).toBe('error')
  })
})
