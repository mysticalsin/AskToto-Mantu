import { afterEach, describe, expect, it, vi } from 'vitest'

const ledger = vi.hoisted(() => vi.fn(async () => true))
vi.mock('electron')
vi.mock('./store', async (original) => ({
  ...(await original<typeof import('./store')>()),
  indexUnavailableAsync: ledger
}))
vi.mock('../logger', () => ({
  auditLog: vi.fn(),
  setAuditActor: vi.fn(),
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))

import { configureMeetingQuiet, resetMeetingQuietForTests } from '../infra/scheduler/meeting-quiet'
import { reconcileMeetingsInBackground, resumeBackfillIfPending } from './ingest'

describe('reading the meetings folder waits for the meeting', () => {
  afterEach(() => {
    resetMeetingQuietForTests()
    ledger.mockClear()
  })

  it('the minute reconcile does nothing while a meeting is listening on a weak PC', async () => {
    let listening = true
    configureMeetingQuiet({ listening: () => listening, strong: false })
    await reconcileMeetingsInBackground()
    expect(ledger).not.toHaveBeenCalled()
    listening = false
    await reconcileMeetingsInBackground()
    expect(ledger).toHaveBeenCalledTimes(1)
  })

  it('an interrupted backfill is resumed after Stop, not during the meeting', async () => {
    let listening = true
    const polls: Array<() => void> = []
    configureMeetingQuiet({
      listening: () => listening,
      strong: false,
      schedule: (run) => {
        polls.push(run)
      }
    })
    const resumed = resumeBackfillIfPending()
    await new Promise((resolve) => setImmediate(resolve))
    expect(ledger).not.toHaveBeenCalled()
    listening = false
    for (const run of polls.splice(0)) run()
    await resumed
    expect(ledger).toHaveBeenCalledTimes(1)
  })
})
