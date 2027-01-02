import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SaveDraftTranscriptResult, SaveMeeting, TranscriptLine } from '@shared/ipc'
import { startDraftAutosave } from './draft-autosave'
import { liveMeetingMarks } from './meeting-marks-live'
import { meetingNotes } from './meeting-notes-live'

const line = { t: 1, speaker: 'them', text: 'hello' } as TranscriptLine

function harness(save: (meeting: SaveMeeting) => Promise<SaveDraftTranscriptResult>) {
  const failures = { current: 0 }
  const warn = vi.fn()
  const stop = startDraftAutosave({
    mode: 'meeting',
    getLines: () => [line],
    getStartedAt: () => 1000,
    title: () => 'Standup',
    save,
    failures,
    warn
  })
  return { failures, warn, stop }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('startDraftAutosave in-flight guard', () => {
  it('skips a tick while the previous save is pending', async () => {
    const save = vi.fn(() => new Promise<SaveDraftTranscriptResult>(() => {}))
    const { stop } = harness(save)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(save).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_000 * 3)
    // three more ticks fired while the first save never settled: none queued another full-transcript save
    expect(save).toHaveBeenCalledTimes(1)
    stop()
  })

  it("a stalled snapshot of the previous meeting never blocks the new meeting's autosave", async () => {
    const save = vi.fn<(m: SaveMeeting) => Promise<SaveDraftTranscriptResult>>(() => new Promise(() => {}))
    let startedAt = 1000
    const stop = startDraftAutosave({
      mode: 'meeting',
      getLines: () => [line],
      getStartedAt: () => startedAt,
      title: () => 'Standup',
      save,
      failures: { current: 0 },
      warn: vi.fn()
    })
    await vi.advanceTimersByTimeAsync(60_000)
    startedAt = 2000 // the same listening effect moved on to another meeting (its own draft path)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(save.mock.calls.map(([m]) => m.startedAt)).toEqual([1000, 2000])
    await vi.advanceTimersByTimeAsync(60_000) // the new meeting's own write is now the one in flight
    expect(save).toHaveBeenCalledTimes(2)
    stop()
  })

  it('starts a new save once the pending one settles', async () => {
    let finish!: (r: SaveDraftTranscriptResult) => void
    const save = vi
      .fn<(m: SaveMeeting) => Promise<SaveDraftTranscriptResult>>()
      .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
      .mockResolvedValue({ status: 'saved' })
    const { stop, failures } = harness(save)
    await vi.advanceTimersByTimeAsync(60_000)
    finish({ status: 'saved' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(save).toHaveBeenCalledTimes(2)
    expect(failures.current).toBe(0)
    stop()
  })

  it('a save past the deadline counts as a failure', async () => {
    const save = vi.fn(() => new Promise<SaveDraftTranscriptResult>(() => {}))
    const { stop, failures, warn } = harness(save)
    await vi.advanceTimersByTimeAsync(60_000) // save starts
    await vi.advanceTimersByTimeAsync(44_000)
    expect(failures.current).toBe(0)
    await vi.advanceTimersByTimeAsync(1_000) // 45 s after it started
    expect(failures.current).toBe(1)
    expect(warn).not.toHaveBeenCalledWith(true)
    stop()
  })

  it('warns when a save stays stalled across ticks (the existing two-failure rule)', async () => {
    const save = vi.fn(() => new Promise<SaveDraftTranscriptResult>(() => {}))
    const { stop, failures, warn } = harness(save)
    await vi.advanceTimersByTimeAsync(60_000 + 45_000)
    expect(failures.current).toBe(1)
    await vi.advanceTimersByTimeAsync(15_000) // the next tick cannot start: counted, warning raised
    expect(failures.current).toBe(2)
    expect(warn).toHaveBeenLastCalledWith(true)
    stop()
  })

  it('a stalled save that finally succeeds clears the warning', async () => {
    let finish!: (r: SaveDraftTranscriptResult) => void
    const save = vi.fn(() => new Promise<SaveDraftTranscriptResult>((resolve) => (finish = resolve)))
    const { stop, failures, warn } = harness(save)
    await vi.advanceTimersByTimeAsync(60_000 + 60_000 + 45_000)
    expect(warn).toHaveBeenLastCalledWith(true)
    finish({ status: 'saved' })
    await vi.advanceTimersByTimeAsync(0)
    expect(failures.current).toBe(0)
    expect(warn).toHaveBeenLastCalledWith(false)
    stop()
  })

  it('keeps the existing behaviour for fast failures and disabled snapshots', async () => {
    const save = vi
      .fn<(m: SaveMeeting) => Promise<SaveDraftTranscriptResult>>()
      .mockResolvedValueOnce({ status: 'failed' })
      .mockResolvedValueOnce({ status: 'failed' })
      .mockResolvedValueOnce({ status: 'disabled' })
    const { stop, failures, warn } = harness(save)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(failures.current).toBe(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(failures.current).toBe(2)
    expect(warn).toHaveBeenLastCalledWith(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(failures.current).toBe(2) // disabled is neither a success nor a failure
    stop()
  })
})

describe('startDraftAutosave in the first minute of a meeting', () => {
  const start = (getLines: () => TranscriptLine[]) => {
    const save = vi.fn<(m: SaveMeeting) => Promise<SaveDraftTranscriptResult>>().mockResolvedValue({ status: 'saved' })
    const startedAt = Date.now()
    const stop = startDraftAutosave({
      mode: 'meeting',
      getLines,
      getStartedAt: () => startedAt,
      title: () => 'Standup',
      save,
      failures: { current: 0 },
      warn: vi.fn()
    })
    return { save, stop }
  }

  it('has a snapshot on disk before a crash at 35 seconds', async () => {
    const { save, stop } = start(() => [line])
    await vi.advanceTimersByTimeAsync(35_000)
    expect(save).toHaveBeenCalled()
    stop()
  })

  it('saves nothing while nobody has spoken, and only when a line was added', async () => {
    let lines: TranscriptLine[] = []
    const { save, stop } = start(() => lines)
    await vi.advanceTimersByTimeAsync(12_000)
    expect(save).not.toHaveBeenCalled()
    lines = [line]
    await vi.advanceTimersByTimeAsync(45_000)
    expect(save).toHaveBeenCalledTimes(1)
    stop()
  })
})

describe('startDraftAutosave and what the person writes during the meeting', () => {
  afterEach(() => vi.unstubAllGlobals())

  const start = () => {
    vi.stubGlobal('window', { toto: { meetingNotesSet: async () => true, meetingMarkSet: async () => true } })
    const save = vi.fn<(m: SaveMeeting) => Promise<SaveDraftTranscriptResult>>().mockResolvedValue({ status: 'saved' })
    const startedAt = Date.now()
    const stop = startDraftAutosave({
      mode: 'meeting',
      getLines: () => [line],
      getStartedAt: () => startedAt,
      title: () => 'Standup',
      save,
      failures: { current: 0 },
      warn: vi.fn()
    })
    return { save, stop, startedAt }
  }

  it('writes the draft as soon as a moment is marked or given a note', async () => {
    const { save, stop, startedAt } = start()
    await vi.advanceTimersByTimeAsync(70_000)
    const before = save.mock.calls.length
    const mark = liveMeetingMarks.add(startedAt)!
    await vi.advanceTimersByTimeAsync(0)
    expect(save).toHaveBeenCalledTimes(before + 1)
    liveMeetingMarks.setNote(startedAt, mark.t, 'pricing')
    await vi.advanceTimersByTimeAsync(0)
    expect(save).toHaveBeenCalledTimes(before + 2)
    stop()
    liveMeetingMarks.clear()
  })

  it('drafts a meeting with no line for the words on a marked moment, not for a bare mark', async () => {
    vi.stubGlobal('window', { toto: { meetingMarkSet: async () => true } })
    const save = vi.fn<(m: SaveMeeting) => Promise<SaveDraftTranscriptResult>>().mockResolvedValue({ status: 'saved' })
    const stop = startDraftAutosave({
      mode: 'meeting',
      getLines: () => [],
      getStartedAt: () => 7000,
      title: () => 'Standup',
      save,
      failures: { current: 0 },
      warn: vi.fn()
    })
    const mark = liveMeetingMarks.add(7000)!
    await vi.advanceTimersByTimeAsync(0)
    expect(save).not.toHaveBeenCalled()
    liveMeetingMarks.setNote(7000, mark.t, 'call about the budget')
    await vi.advanceTimersByTimeAsync(0)
    expect(save.mock.calls.map(([m]) => [m.startedAt, m.lines.length])).toEqual([[7000, 0]])
    stop()
    liveMeetingMarks.clear()
  })

  it('writes the draft as soon as a scratchpad note changes, and not after the meeting', async () => {
    const { save, stop } = start()
    await vi.advanceTimersByTimeAsync(70_000)
    const before = save.mock.calls.length
    meetingNotes.add('ask about the renewal')
    await vi.advanceTimersByTimeAsync(0)
    expect(save).toHaveBeenCalledTimes(before + 1)
    stop()
    meetingNotes.add('after')
    await vi.advanceTimersByTimeAsync(0)
    expect(save).toHaveBeenCalledTimes(before + 1)
    meetingNotes.leave()
  })
})

describe('startDraftAutosave when another meeting takes over', () => {
  it('asks for one draft of it at the tick, and counts no failure', async () => {
    vi.stubGlobal('window', { toto: { meetingNotesSet: async () => true } })
    let startedAt = 5000
    const failures = { current: 0 }
    const save = vi.fn<(m: SaveMeeting) => Promise<SaveDraftTranscriptResult>>().mockResolvedValue({ status: 'saved' })
    const stop = startDraftAutosave({
      mode: 'meeting',
      getLines: () => [line],
      getStartedAt: () => startedAt,
      title: () => 'Standup',
      save: (m) => {
        void save(m)
        return new Promise(() => {}) // still with main
      },
      failures,
      warn: vi.fn()
    })
    meetingNotes.add('of the first meeting')
    startedAt = 6000
    await vi.advanceTimersByTimeAsync(60_000)
    expect(save.mock.calls.map(([m]) => m.startedAt)).toEqual([5000, 6000])
    expect(failures.current).toBe(0)
    stop()
    meetingNotes.leave()
    vi.unstubAllGlobals()
  })
})

describe('startDraftAutosave for a meeting without a transcript line', () => {
  it('writes the draft as soon as a note is written, and at the next tick', async () => {
    vi.stubGlobal('window', { toto: { meetingNotesSet: async () => true } })
    const save = vi
      .fn<(m: SaveMeeting) => Promise<SaveDraftTranscriptResult>>()
      .mockImplementation(async () => ({ status: 'saved' }))
    const stop = startDraftAutosave({
      mode: 'meeting',
      getLines: () => [],
      getStartedAt: () => 7000,
      title: () => 'meeting meeting',
      save,
      failures: { current: 0 },
      warn: vi.fn()
    })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(save).not.toHaveBeenCalled() // nothing said and nothing written: no file
    meetingNotes.add('call them back')
    await vi.advanceTimersByTimeAsync(0)
    expect(save.mock.calls.map(([m]) => [m.startedAt, m.lines])).toEqual([[7000, []]])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(save).toHaveBeenCalledTimes(2)
    stop()
    meetingNotes.leave()
    vi.unstubAllGlobals()
  })
})
