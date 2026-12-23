import { describe, expect, it, vi } from 'vitest'
import { consumeVadPcm, type ImportJobPipelineHost } from './import-job-pipelines'
import type { ImportJob } from './import-job-types'

describe('imported recording speaker attribution', () => {
  it('names the speaker who talks most in a window, not the one who opens it', async () => {
    // 12 s of signal with short dips: one window. A speaks for the first 5 s, B for the other 7 s.
    const pcm = new Float32Array(16_000 * 12).map(
      (_, i) => (Math.floor(i / 4800) % 5 === 4 ? 0.001 : 0.3) * Math.sin(i / 5)
    )
    const job = {
      jobId: 'job-1',
      lines: [],
      sourceMtimeMs: 1_000_000,
      cursor: 0,
      state: 'transcribing'
    } as unknown as ImportJob
    const host = {
      takePcm: () => [pcm],
      fail: vi.fn(async () => undefined),
      persist: vi.fn(async () => undefined),
      attemptAccepts: () => true,
      isAttemptStopped: () => false,
      retentionAllowed: () => true,
      stopIfPolicyHeld: async () => false,
      transcribeWithRetry: async () => 'we cannot accept that price it is far too high',
      deps: {
        diarizeFullAudio: async () => [
          { startSec: 0, endSec: 5, speaker: 'Speaker 1' },
          { startSec: 5, endSec: 12, speaker: 'Speaker 2' }
        ]
      }
    } as unknown as ImportJobPipelineHost
    const attempt = {
      identity: {} as never,
      accepting: true,
      tailAllowed: true,
      speakerOwned: true,
      finalized: false,
      disposed: false
    }
    await consumeVadPcm(host, job, attempt)
    expect(job.lines.map((l) => l.name)).toEqual(['Speaker 2'])
  })
})
