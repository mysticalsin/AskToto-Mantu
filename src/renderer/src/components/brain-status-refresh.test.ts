import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrainStatus } from '@shared/brain'
import { INTELLIGENCE_STATUS_UNAVAILABLE } from '@shared/intelligence-pass'
import { createBrainRefresh } from './brain-refresh'
import {
  applyBrainSnapshot,
  applyStatusRead,
  brainStatusError,
  brainStatusIsWorking,
  brainStatusPollInterval,
  createBrainSnapshotRead,
  createReadAgainRule,
  createStatusSequencer,
  failStatusRead,
  READ_AGAIN_AFTER_FAILURE_MS,
  sharedFailure,
  shouldRefreshAfterBrainStatus,
  shouldRefreshAfterBrainStatusTransition
} from './brain-status-refresh'

describe('in-app Intelligence status refresh', () => {
  it('keeps the control busy through recap/publication completion after the extraction queue drains', () => {
    expect(brainStatusIsWorking({ intelligenceIndex: { running: true } })).toBe(true)
    expect(brainStatusIsWorking({ intelligenceIndex: { running: false, lastError: 'Retry' } })).toBe(false)
    expect(brainStatusIsWorking({ backfill: { total: 0, done: 0, running: false, preparing: true } })).toBe(true)
    expect(brainStatusIsWorking({ live: { pending: 1, running: true } })).toBe(true)
    expect(brainStatusIsWorking(null)).toBe(false)
  })
  it('keeps a compact idle poll alive so a later automatic ingest is noticed', () => {
    expect(brainStatusPollInterval(false)).toBe(2_000)
    expect(brainStatusPollInterval(true)).toBe(1_000)
  })

  it('blames the AI provider only for what the AI refused', () => {
    expect(sharedFailure({ topError: '404 page not found' })).toBe(
      'Your AI provider is failing: 404 page not found. Check Settings → AI'
    )
    expect(sharedFailure({ topError: 'Meeting file could not be decrypted.', topErrorUnread: true })).toBe(
      'Some saved meetings cannot be read on this computer: Meeting file could not be decrypted.'
    )
    expect(sharedFailure(null)).toBeNull()
  })

  it('shows terminal indexing errors without carrying a previous failure into a running retry', () => {
    expect(brainStatusError({ intelligenceIndex: { running: false, lastError: 'Retry indexing' } })).toBe(
      'Retry indexing'
    )
    expect(brainStatusError({ intelligenceIndex: { running: true, lastError: 'Previous failure' } })).toBeNull()
    expect(brainStatusError({ error: 'Sign in', intelligenceIndex: { running: true } })).toBe('Sign in')
    expect(brainStatusError(null)).toBeNull()
  })

  it('does one full refresh when a live or Index run settles', () => {
    expect(shouldRefreshAfterBrainStatusTransition(true, false)).toBe(true)
    expect(shouldRefreshAfterBrainStatusTransition(false, false)).toBe(false)
  })

  it('refreshes a same-count Intelligence change when its persisted revision advances', () => {
    expect(
      shouldRefreshAfterBrainStatus({ previousRevision: 8, revision: 9, wasWorking: false, isWorking: false })
    ).toBe(true)
  })

  it('drops a status read that started before an already-applied newer read', () => {
    const seq = createStatusSequencer()
    const t1 = seq.begin()
    const t2 = seq.begin()
    expect(seq.accept(t2)).toBe(true)
    expect(seq.accept(t1)).toBe(false)
  })

  it('accepts status reads that settle in the order they began', () => {
    const seq = createStatusSequencer()
    const t1 = seq.begin()
    expect(seq.accept(t1)).toBe(true)
    const t2 = seq.begin()
    expect(seq.accept(t2)).toBe(true)
  })

  it('treats only the most recently begun read as the latest', () => {
    const seq = createStatusSequencer()
    const t1 = seq.begin()
    expect(seq.isLatest(t1)).toBe(true)
    const t2 = seq.begin()
    expect(seq.isLatest(t1)).toBe(false)
    expect(seq.isLatest(t2)).toBe(true)
  })

  describe('applying reads out of order', () => {
    const newer = { revision: 5 } as BrainStatus
    const older = { revision: 4, error: 'Sign in' } as BrainStatus
    const harness = () => {
      const calls: string[] = []
      const set = {
        setStatus: (s: BrainStatus | null) => calls.push(`status:${s?.revision ?? 'null'}`),
        setStatusError: (m: string | null) => calls.push(`statusError:${m}`),
        setError: (m: string | null) => calls.push(`error:${m}`)
      }
      return { calls, set }
    }
    type Snap = { st: BrainStatus | null; data: string }
    const wiring = () => {
      const { calls, set } = harness()
      const seq = createStatusSequencer()
      const reads: { resolve: (snapshot: Snap) => void; reject: (error: unknown) => void }[] = []
      const readSnapshot = vi.fn(
        () =>
          new Promise<Snap>((resolve, reject) => {
            reads.push({ resolve, reject })
          })
      )
      const full = createBrainSnapshotRead(seq, readSnapshot, set, (snapshot) => calls.push(`data:${snapshot.data}`))
      // The same composition BrainView uses after the fix.
      const refresh = createBrainRefresh(full.read, full.apply, full.fail, () => undefined)
      const pollSet = { setStatus: set.setStatus, setStatusError: set.setStatusError }
      /** What the compact poll does with a status it read: begin a token, then apply. */
      const poll = (status: BrainStatus): boolean => applyStatusRead(seq, seq.begin(), status, null, pollSet)
      return { calls, seq, reads, readSnapshot, refresh, poll, pollSet }
    }

    it('never sets status or either error from a read that started before an applied newer one', () => {
      const seq = createStatusSequencer()
      const { calls, set } = harness()
      const t1 = seq.begin()
      const t2 = seq.begin()
      applyStatusRead(seq, t2, newer, null, set)
      calls.length = 0
      applyStatusRead(seq, t1, older, null, set)
      expect(calls).toEqual([])
    })

    it('applies status and both errors from an in-order read', () => {
      const seq = createStatusSequencer()
      const { calls, set } = harness()
      applyStatusRead(seq, seq.begin(), older, null, set)
      expect(calls).toEqual(['status:4', 'error:Sign in', 'statusError:null'])
    })

    it('does not show "unavailable" when an older read rejects after a newer one applied', () => {
      const seq = createStatusSequencer()
      const { calls, set } = harness()
      const t1 = seq.begin()
      const t2 = seq.begin()
      applyStatusRead(seq, t2, newer, null, set)
      calls.length = 0
      failStatusRead(seq, t1, () => set.setStatusError('unavailable'))
      expect(calls).toEqual([])
    })

    it('stays quiet when an older read rejects while a newer read is still in flight', () => {
      const seq = createStatusSequencer()
      const { calls, set } = harness()
      const t1 = seq.begin()
      const t2 = seq.begin()
      failStatusRead(seq, t1, () => set.setStatusError('unavailable'))
      expect(calls).toEqual([])
      applyStatusRead(seq, t2, newer, null, set)
      expect(calls).toEqual(['status:5', 'error:null', 'statusError:null'])
    })

    it('does not let an older read that resolves after a newer rejection write status or clear the error', () => {
      const seq = createStatusSequencer()
      const { calls, set } = harness()
      const t1 = seq.begin()
      const t2 = seq.begin()
      failStatusRead(seq, t2, () => set.setStatusError('unavailable'))
      expect(applyStatusRead(seq, t1, older, null, set)).toBe(false)
      expect(calls).toEqual(['statusError:unavailable'])
    })

    it('writes the whole snapshot from an in-order read', () => {
      const seq = createStatusSequencer()
      const { calls, set } = harness()
      const fresh = applyBrainSnapshot(seq, seq.begin(), newer, set, () => calls.push('snapshot'))
      expect(calls).toEqual(['status:5', 'error:null', 'statusError:null', 'snapshot'])
      expect(fresh).toBe(true)
    })

    it('writes the data but skips the status of a stale snapshot', () => {
      const seq = createStatusSequencer()
      const { calls, set } = harness()
      const t1 = seq.begin()
      const t2 = seq.begin()
      applyStatusRead(seq, t2, newer, null, set)
      calls.length = 0
      const fresh = applyBrainSnapshot(seq, t1, older, set, () => calls.push('snapshot'))
      expect(calls).toEqual(['error:null', 'snapshot'])
      expect(fresh).toBe(false)
    })

    it('writes the data of an older snapshot and leaves a newer rejection in place', () => {
      const seq = createStatusSequencer()
      const { calls, set } = harness()
      const t1 = seq.begin()
      const t2 = seq.begin()
      failStatusRead(seq, t2, () => set.setStatusError('unavailable'))
      calls.length = 0
      const fresh = applyBrainSnapshot(seq, t1, older, set, () => calls.push('snapshot'))
      expect(calls).toEqual(['error:null', 'snapshot'])
      expect(fresh).toBe(false)
    })

    it('shows "unavailable" when the newest read rejects', () => {
      const seq = createStatusSequencer()
      const { calls, set } = harness()
      failStatusRead(seq, seq.begin(), () => set.setStatusError('unavailable'))
      expect(calls).toEqual(['statusError:unavailable'])
    })

    it('applies status, error and data from a full read that is still the newest read', async () => {
      const w = wiring()
      const done = w.refresh()
      await vi.waitFor(() => expect(w.readSnapshot).toHaveBeenCalledTimes(1))
      w.reads[0].resolve({ st: { revision: 6 } as BrainStatus, data: 'full' })
      await expect(done).resolves.toEqual({ ok: true })
      expect(w.calls).toEqual(['status:6', 'error:null', 'statusError:null', 'data:full'])
    })

    it('does not let a poll that began before the full read overwrite its status', async () => {
      const w = wiring()
      const olderToken = w.seq.begin()
      const done = w.refresh()
      await vi.waitFor(() => expect(w.readSnapshot).toHaveBeenCalledTimes(1))
      w.reads[0].resolve({ st: { revision: 6 } as BrainStatus, data: 'full' })
      await done
      w.calls.length = 0
      expect(applyStatusRead(w.seq, olderToken, newer, null, w.pollSet)).toBe(false)
      expect(w.calls).toEqual([])
    })

    it('still fences a poll that began before a full read that failed', async () => {
      const w = wiring()
      const olderToken = w.seq.begin()
      const done = w.refresh()
      await vi.waitFor(() => expect(w.readSnapshot).toHaveBeenCalledTimes(1))
      w.reads[0].reject(new Error('read failed'))
      await expect(done).resolves.toEqual({ ok: false })
      w.calls.length = 0
      expect(applyStatusRead(w.seq, olderToken, newer, null, w.pollSet)).toBe(false)
      expect(w.calls).toEqual([])
    })

    it('writes the data of a full read that a newer poll overtook, and keeps the newer status', async () => {
      const w = wiring()
      const done = w.refresh()
      await vi.waitFor(() => expect(w.readSnapshot).toHaveBeenCalledTimes(1))
      expect(w.poll(newer)).toBe(true)
      w.calls.length = 0
      w.reads[0].resolve({ st: older, data: 'full' })
      await expect(done).resolves.toEqual({ ok: true })
      expect(w.calls).toEqual(['error:null', 'data:full'])
      expect(w.readSnapshot).toHaveBeenCalledTimes(1)
    })

    it('shows the failure of a full read when a newer status read began before it failed', async () => {
      const w = wiring()
      const done = w.refresh()
      await vi.waitFor(() => expect(w.readSnapshot).toHaveBeenCalledTimes(1))
      w.seq.begin()
      w.reads[0].reject(new Error('read failed'))
      await expect(done).resolves.toEqual({ ok: false })
      expect(w.calls).toEqual([`error:${INTELLIGENCE_STATUS_UNAVAILABLE}`])
    })

    it('shows the failure of a full read when a newer status read already applied', async () => {
      const w = wiring()
      const done = w.refresh()
      await vi.waitFor(() => expect(w.readSnapshot).toHaveBeenCalledTimes(1))
      w.poll(newer)
      w.calls.length = 0
      w.reads[0].reject(new Error('read failed'))
      await expect(done).resolves.toEqual({ ok: false })
      expect(w.calls).toEqual([`error:${INTELLIGENCE_STATUS_UNAVAILABLE}`])
    })
  })
})

describe('when the page reads everything again', () => {
  const after = (revision: number | undefined, isWorking = false) => ({ firstRead: false, revision, isWorking })
  const during = (revision: number | undefined, isWorking = false) => ({ firstRead: true, revision, isWorking })

  it('asks nothing for the revision already shown, and once for a newer one', () => {
    const rule = createReadAgainRule()
    rule.shown(7)
    expect(rule.wanted(after(7))).toBe(false)
    expect(rule.wanted(after(8))).toBe(true)
    expect(rule.wanted(after(8))).toBe(false)
  })

  it('waits for the first read, then asks once if that read brought an older revision', () => {
    const rule = createReadAgainRule()
    expect(rule.wanted(during(7))).toBe(false)
    rule.shown(6)
    expect(rule.wanted(after(7))).toBe(true)
    expect(rule.wanted(after(7))).toBe(false)
  })

  it('asks once when a run that was at work during the first read has ended', () => {
    const rule = createReadAgainRule()
    expect(rule.wanted(during(7, true))).toBe(false)
    rule.shown(7)
    expect(rule.wanted(after(7))).toBe(true)
    expect(rule.wanted(after(7))).toBe(false)
  })

  it('asks once after a first read that showed nothing', () => {
    const rule = createReadAgainRule()
    expect(rule.wanted(during(7))).toBe(false)
    expect(rule.wanted(after(7))).toBe(true)
    expect(rule.wanted(after(7))).toBe(false)
  })

  describe('after a read that failed', () => {
    // Only the clock is faked: the rule reads Date.now and sets no timer.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(0)
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it('asks again 10 s later, once for each failure', () => {
      const rule = createReadAgainRule()
      rule.shown(7)
      for (const failedAt of [0, 60_000]) {
        vi.setSystemTime(failedAt)
        rule.failed()
        vi.setSystemTime(failedAt + READ_AGAIN_AFTER_FAILURE_MS - 1)
        expect(rule.wanted(after(7))).toBe(false)
        vi.setSystemTime(failedAt + READ_AGAIN_AFTER_FAILURE_MS)
        expect(rule.wanted(after(7))).toBe(true)
        vi.setSystemTime(failedAt + 3 * READ_AGAIN_AFTER_FAILURE_MS)
        expect(rule.wanted(after(7))).toBe(false)
      }
    })

    it('asks no more once a read was shown', () => {
      const rule = createReadAgainRule()
      rule.shown(7)
      rule.failed()
      rule.shown(7)
      vi.setSystemTime(READ_AGAIN_AFTER_FAILURE_MS)
      expect(rule.wanted(after(7))).toBe(false)
    })
  })
})
