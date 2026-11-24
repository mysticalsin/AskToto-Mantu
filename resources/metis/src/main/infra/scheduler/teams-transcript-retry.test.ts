import { describe, expect, it, vi } from 'vitest'
import { TEAMS_TRANSCRIPT_RETRY_MS, retryWhileTranscriptPending } from './teams-transcript-retry'

/** A hand-driven scheduler: each wakeup waits until the test fires it. */
function manualSchedule() {
  const queued: Array<{ run: () => void; delayMs: number }> = []
  return {
    queued,
    schedule: (run: () => void, delayMs: number) => {
      queued.push({ run, delayMs })
    },
    async fireNext() {
      const next = queued.shift()
      next?.run()
      for (let i = 0; i < 3; i += 1) await Promise.resolve()
    }
  }
}

describe('Teams transcript retries', () => {
  it('waits about 3, 10 and 30 minutes after the save, measured from the save each time', () => {
    expect(TEAMS_TRANSCRIPT_RETRY_MS).toEqual([3 * 60_000, 10 * 60_000, 30 * 60_000])
  })

  it('tries again while the transcript is pending, then stops after the last delay', async () => {
    const clock = manualSchedule()
    const attempt = vi.fn(async () => ({ pending: true }))
    retryWhileTranscriptPending(attempt, TEAMS_TRANSCRIPT_RETRY_MS, clock.schedule)

    expect(clock.queued.map((q) => q.delayMs)).toEqual([3 * 60_000])
    await clock.fireNext()
    expect(clock.queued.map((q) => q.delayMs)).toEqual([7 * 60_000])
    await clock.fireNext()
    expect(clock.queued.map((q) => q.delayMs)).toEqual([20 * 60_000])
    await clock.fireNext()
    expect(attempt).toHaveBeenCalledTimes(3)
    expect(clock.queued).toEqual([])
  })

  it('stops as soon as a try is no longer pending', async () => {
    const clock = manualSchedule()
    const attempt = vi.fn(async () => ({ pending: false }))
    retryWhileTranscriptPending(attempt, TEAMS_TRANSCRIPT_RETRY_MS, clock.schedule)
    await clock.fireNext()
    expect(attempt).toHaveBeenCalledTimes(1)
    expect(clock.queued).toEqual([])
  })

  it('a try that throws ends the retries quietly', async () => {
    const clock = manualSchedule()
    const attempt = vi.fn(async () => {
      throw new Error('disk gone')
    })
    retryWhileTranscriptPending(attempt, TEAMS_TRANSCRIPT_RETRY_MS, clock.schedule)
    await clock.fireNext()
    expect(attempt).toHaveBeenCalledTimes(1)
    expect(clock.queued).toEqual([])
  })
})
