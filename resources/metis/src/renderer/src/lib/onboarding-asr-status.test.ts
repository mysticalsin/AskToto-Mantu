import { describe, expect, it, vi } from 'vitest'
import type { AsrAssetsStatus, ImportAssetsProgress } from '@shared/ipc'
import {
  IDLE_ASR_STATUS,
  createAsrStatusTracker,
  nextAsrStatusFromPoll,
  nextAsrStatusFromPush,
  pollAsrStatus,
  raceAsrSnapshot,
  retryAsrEnsure
} from './onboarding-setup-rows'

function trackerAt(initial: AsrAssetsStatus) {
  const seen: AsrAssetsStatus[] = []
  return { tracker: createAsrStatusTracker(initial, (s) => seen.push(s)), seen }
}

describe('onboarding ASR status tracker: every write path respects a newer ready', () => {
  it('a stale ensure result (not ready) arriving after a ready push is ignored', () => {
    const { tracker } = trackerAt(IDLE_ASR_STATUS)
    tracker.push({ status: 'ready', progress: 1, label: 'Ready' })
    expect(tracker.ensure(DOWNLOADING)).toEqual(READY)
    expect(tracker.current).toEqual(READY)
  })

  it('a stale status snapshot (initial race or setup poll) after ready is ignored', () => {
    const { tracker } = trackerAt(READY)
    expect(tracker.snapshot(DOWNLOADING)).toEqual(READY)
    expect(tracker.current).toEqual(READY)
  })

  it('the setup row shows ready when a late downloading push follows ready', () => {
    const { tracker } = trackerAt(READY)
    expect(tracker.rowPush(pushOf(DOWNLOADING))).toEqual(READY)
  })

  it('the setup row follows live progress before ready', () => {
    const { tracker } = trackerAt(DOWNLOADING)
    expect(tracker.rowPush({ ...pushOf(DOWNLOADING), progress: 0.8 })).toMatchObject({ progress: 0.8 })
  })

  it('ensure and snapshot results still land before ready, and a ready ensure result lands', () => {
    const { tracker, seen } = trackerAt(IDLE_ASR_STATUS)
    tracker.snapshot(DOWNLOADING)
    tracker.ensure(READY)
    expect(seen).toEqual([DOWNLOADING, READY])
  })

  it('a new attempt lifts the ready lock, so its progress is shown', () => {
    const { tracker } = trackerAt(READY)
    const attempt = tracker.beginAttempt()
    expect(tracker.retry(DOWNLOADING, attempt)).toEqual(DOWNLOADING)
  })
})

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

describe('onboarding ASR status: overlapping async arrivals', () => {
  it('a status poll that resolves after its effect was disposed does not replace newer progress', async () => {
    const { tracker } = trackerAt(IDLE_ASR_STATUS)
    const slow = deferred<AsrAssetsStatus>()
    let live = true
    const polling = pollAsrStatus(
      tracker,
      () => slow.promise,
      () => live
    )
    live = false
    tracker.push({ ...pushOf(DOWNLOADING), progress: 0.9 })
    slow.resolve({ ...DOWNLOADING, progress: 0.1 })
    await polling
    expect(tracker.current.progress).toBe(0.9)
  })

  it('the still-downloading placeholder never replaces newer real progress', async () => {
    const { tracker } = trackerAt(IDLE_ASR_STATUS)
    const status = deferred<AsrAssetsStatus>()
    const racing = raceAsrSnapshot(tracker, status.promise, () => true, 5)
    tracker.push({ ...pushOf(DOWNLOADING), progress: 0.6 })
    const shown = await racing
    expect(tracker.current.progress).toBe(0.6)
    expect(shown.progress).toBe(0.6)
  })

  it('the placeholder is still shown when nothing newer exists', async () => {
    const { tracker } = trackerAt(IDLE_ASR_STATUS)
    const shown = await raceAsrSnapshot(tracker, deferred<AsrAssetsStatus>().promise, () => true, 5)
    expect(shown.status).toBe('downloading')
    expect(tracker.current).toEqual(shown)
  })

  it('a snapshot race that resolves after dispose commits nothing', async () => {
    const { tracker } = trackerAt(IDLE_ASR_STATUS)
    const status = deferred<AsrAssetsStatus>()
    let live = true
    const racing = raceAsrSnapshot(tracker, status.promise, () => live, 1000)
    live = false
    status.resolve(DOWNLOADING)
    await racing
    expect(tracker.current).toEqual(IDLE_ASR_STATUS)
  })

  it('a second Try again press while one is running does not start another ensure', async () => {
    const { tracker } = trackerAt(ERRORED)
    const ensure = deferred<AsrAssetsStatus>()
    const call = vi.fn(() => ensure.promise)
    const first = retryAsrEnsure(tracker, call)
    const second = retryAsrEnsure(tracker, call)
    ensure.resolve(READY)
    await Promise.all([first, second])
    expect(call).toHaveBeenCalledTimes(1)
    expect(tracker.current).toEqual(READY)
  })

  it('a slow Try again result does not overwrite a ready that arrived meanwhile', async () => {
    const { tracker } = trackerAt(ERRORED)
    const ensure = deferred<AsrAssetsStatus>()
    const retrying = retryAsrEnsure(tracker, () => ensure.promise)
    tracker.push(pushOf(READY))
    ensure.resolve(ERRORED)
    await retrying
    await flush()
    expect(tracker.current).toEqual(READY)
  })

  it('only the newest attempt stamp commits', () => {
    const { tracker } = trackerAt(ERRORED)
    const older = tracker.beginAttempt()
    const newer = tracker.beginAttempt()
    tracker.retry(READY, older)
    expect(tracker.current).toEqual(ERRORED)
    expect(tracker.retry(DOWNLOADING, newer)).toEqual(DOWNLOADING)
  })

  it('after a new attempt starts, a genuine failure push after ready is shown; without one it is not', () => {
    const locked = trackerAt(READY).tracker
    locked.push(pushOf(ERRORED))
    expect(locked.current).toEqual(READY)

    const { tracker } = trackerAt(READY)
    tracker.beginAttempt()
    tracker.push(pushOf(ERRORED))
    expect(tracker.current).toMatchObject({ status: 'error' })
  })
})

const READY: AsrAssetsStatus = { status: 'ready', progress: 1, label: 'Ready', ready: true }
const DOWNLOADING: AsrAssetsStatus = { status: 'downloading', progress: 0.4, label: 'Downloading', ready: false }
const ERRORED: AsrAssetsStatus = { status: 'error', progress: 0, label: 'Failed', error: 'Failed', ready: false }
const pushOf = (s: AsrAssetsStatus): ImportAssetsProgress => ({
  status: s.status,
  progress: s.progress,
  label: s.label
})

describe('onboarding ASR status: newest wins, but never regress from ready', () => {
  it('a late downloading push after ready does not flip onboarding back from ready', () => {
    expect(nextAsrStatusFromPush(READY, pushOf(DOWNLOADING))).toEqual(READY)
  })

  it('a late idle or error push after ready does not flip onboarding back from ready', () => {
    expect(nextAsrStatusFromPush(READY, { status: 'idle', progress: 0, label: '' })).toEqual(READY)
    expect(nextAsrStatusFromPush(READY, pushOf(ERRORED))).toEqual(READY)
  })

  it('progress pushes before ready are applied, and a ready push lands', () => {
    expect(nextAsrStatusFromPush(DOWNLOADING, { ...pushOf(DOWNLOADING), progress: 0.7 }).progress).toBe(0.7)
    expect(nextAsrStatusFromPush(DOWNLOADING, pushOf(READY))).toMatchObject({ status: 'ready', ready: true })
  })

  it('a push after error is applied so a retry can show progress', () => {
    expect(nextAsrStatusFromPush(ERRORED, pushOf(DOWNLOADING))).toMatchObject({ status: 'downloading' })
  })

  it('the poll path keeps ready and error terminal exactly as before', () => {
    expect(nextAsrStatusFromPoll(READY, DOWNLOADING)).toEqual(READY)
    expect(nextAsrStatusFromPoll(ERRORED, DOWNLOADING)).toEqual(ERRORED)
    expect(nextAsrStatusFromPoll(DOWNLOADING, READY)).toEqual(READY)
  })
})
