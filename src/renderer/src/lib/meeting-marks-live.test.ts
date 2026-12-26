import { afterEach, describe, expect, it, vi } from 'vitest'
import { MARK_NOTE_MAX, MARKS_MAX } from '@shared/meeting-marks'
import { lineAtMark } from '../components/review/ReviewMarks'
import { liveMeetingMarks } from './meeting-marks-live'

type MarkReport = { startedAt: number; mark: { t: number; note: string } }

afterEach(() => {
  liveMeetingMarks.clear()
  vi.unstubAllGlobals()
})

function stubMarkSet(impl: (report: MarkReport) => Promise<boolean> | boolean) {
  const meetingMarkSet = vi.fn(impl)
  vi.stubGlobal('window', { toto: { meetingMarkSet } })
  return meetingMarkSet
}

async function drain(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

/** Resolves manual bridges left in flight so a later test cannot skip a send on a stale key. */
async function settle(resolvers: Array<(value: boolean) => void>, value = true): Promise<void> {
  for (let guard = 0; guard < 6; guard++) {
    const batch = resolvers.splice(0, resolvers.length)
    if (batch.length === 0) break
    for (const resolve of batch) resolve(value)
    await drain()
  }
}

describe('live meeting marks', () => {
  it('marks an instant, adds a note later, reports each change to main, and keeps meetings apart', () => {
    const meetingMarkSet = vi.fn(async () => true)
    vi.stubGlobal('window', { toto: { meetingMarkSet } })
    expect(liveMeetingMarks.add(1000, '', 5000)).toEqual({ t: 5000, note: '' })
    liveMeetingMarks.setNote(1000, 5000, '  ask about  renewal ')
    expect(liveMeetingMarks.forMeeting(1000)).toEqual([{ t: 5000, note: 'ask about renewal' }])
    expect(meetingMarkSet).toHaveBeenLastCalledWith({ startedAt: 1000, mark: { t: 5000, note: 'ask about renewal' } })
    expect(liveMeetingMarks.forMeeting(2000)).toEqual([])
    liveMeetingMarks.add(2000, '', 9000)
    expect(liveMeetingMarks.forMeeting(1000)).toEqual([])
  })
  it('does nothing without a meeting start', () => {
    expect(liveMeetingMarks.add(0)).toBeNull()
  })
  it('points a mark at the first line at or after it, else the last', () => {
    const lines = [{ t: 10 }, { t: 20 }, { t: 30 }]
    expect(lineAtMark(lines, 15)).toBe(1)
    expect(lineAtMark(lines, 99)).toBe(2)
    expect(lineAtMark([], 1)).toBeNull()
  })

  it('retries a rejected mark on the next add, then sends the new mark', async () => {
    const meetingMarkSet = stubMarkSet(async () => true)
    meetingMarkSet.mockRejectedValueOnce(new Error('disk'))
    expect(liveMeetingMarks.add(1000, 'note-a', 5000)).toEqual({ t: 5000, note: 'note-a' })
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(1000)).toBe(1))
    liveMeetingMarks.add(1000, 'note-b', 6000)
    await vi.waitFor(() => expect(meetingMarkSet).toHaveBeenCalledTimes(3))
    expect(meetingMarkSet.mock.calls.map((call) => call[0])).toEqual([
      { startedAt: 1000, mark: { t: 5000, note: 'note-a' } },
      { startedAt: 1000, mark: { t: 5000, note: 'note-a' } },
      { startedAt: 1000, mark: { t: 6000, note: 'note-b' } }
    ])
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(1000)).toBe(0))
    expect(liveMeetingMarks.forMeeting(1000)).toEqual([
      { t: 5000, note: 'note-a' },
      { t: 6000, note: 'note-b' }
    ])
  })

  it('counts a false meetingMarkSet result as a failed write', async () => {
    const meetingMarkSet = stubMarkSet(async () => false)
    liveMeetingMarks.add(1000, 'note-c', 5000)
    await vi.waitFor(() => expect(meetingMarkSet).toHaveBeenCalledTimes(1))
    await drain()
    expect(liveMeetingMarks.pendingCount(1000)).toBe(1)
    expect(liveMeetingMarks.forMeeting(1000)).toEqual([{ t: 5000, note: 'note-c' }])
  })

  it('leaves nothing pending after a successful write and keeps the Review list', async () => {
    const meetingMarkSet = stubMarkSet(async () => true)
    liveMeetingMarks.add(1000, 'note-d', 5000)
    const review = liveMeetingMarks.forMeeting(1000).slice()
    await vi.waitFor(() => expect(meetingMarkSet).toHaveBeenCalledTimes(1))
    await drain()
    expect(liveMeetingMarks.pendingCount(1000)).toBe(0)
    expect(liveMeetingMarks.forMeeting(1000)).toEqual(review)
    expect(review).toEqual([{ t: 5000, note: 'note-d' }])
  })

  it('does not resend the previous meeting after the final flush on a new meeting', async () => {
    const meetingMarkSet = stubMarkSet(async () => false)
    liveMeetingMarks.add(1000, 'note-e', 5000)
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(1000)).toBe(1))
    liveMeetingMarks.add(2000, 'note-f', 9000)
    await vi.waitFor(() => {
      const old = meetingMarkSet.mock.calls.filter((call) => call[0].startedAt === 1000)
      expect(old).toHaveLength(2)
    })
    const oldCalls = meetingMarkSet.mock.calls.filter((call) => call[0].startedAt === 1000).length
    await drain()
    liveMeetingMarks.flush(1000)
    liveMeetingMarks.add(2000, 'note-g', 9500)
    await drain()
    const stillOld = meetingMarkSet.mock.calls.filter((call) => call[0].startedAt === 1000)
    expect(stillOld).toHaveLength(oldCalls)
    expect(liveMeetingMarks.pendingCount(1000)).toBe(0)
    expect(liveMeetingMarks.forMeeting(1000)).toEqual([])
    expect(liveMeetingMarks.forMeeting(2000)).toEqual([
      { t: 9000, note: 'note-f' },
      { t: 9500, note: 'note-g' }
    ])
  })

  it('flush retries pending marks in order and clears them once they land', async () => {
    const meetingMarkSet = stubMarkSet(async () => false)
    liveMeetingMarks.add(1000, 'note-a', 5000)
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(1000)).toBe(1))
    liveMeetingMarks.add(1000, 'note-b', 7000)
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(1000)).toBe(2))
    expect(meetingMarkSet.mock.calls.map((call) => call[0].mark.t)).toEqual([5000, 5000, 7000])
    meetingMarkSet.mockResolvedValue(true)
    liveMeetingMarks.flush(1000)
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(1000)).toBe(0))
    expect(meetingMarkSet.mock.calls.map((call) => call[0].mark)).toEqual([
      { t: 5000, note: 'note-a' },
      { t: 5000, note: 'note-a' },
      { t: 7000, note: 'note-b' },
      { t: 5000, note: 'note-a' },
      { t: 7000, note: 'note-b' }
    ])
    expect(liveMeetingMarks.forMeeting(1000)).toEqual([
      { t: 5000, note: 'note-a' },
      { t: 7000, note: 'note-b' }
    ])
    liveMeetingMarks.flush(1000)
    await drain()
    expect(meetingMarkSet).toHaveBeenCalledTimes(5)
  })

  it('retries only the newest note when the same instant is still pending', async () => {
    const meetingMarkSet = stubMarkSet(async () => false)
    liveMeetingMarks.add(1000, 'stale', 5000)
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(1000)).toBe(1))
    meetingMarkSet.mockResolvedValue(true)
    liveMeetingMarks.setNote(1000, 5000, '  fresh  note ')
    await vi.waitFor(() => expect(meetingMarkSet).toHaveBeenCalledTimes(2))
    expect(meetingMarkSet.mock.calls[1]?.[0]).toEqual({
      startedAt: 1000,
      mark: { t: 5000, note: 'fresh note' }
    })
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(1000)).toBe(0))
    expect(liveMeetingMarks.forMeeting(1000)).toEqual([{ t: 5000, note: 'fresh note' }])
  })

  it('does not resend a mark after clear finishes its last flush', async () => {
    const meetingMarkSet = stubMarkSet(async () => false)
    liveMeetingMarks.add(1000, 'note-a', 5000)
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(1000)).toBe(1))
    liveMeetingMarks.clear()
    await vi.waitFor(() => {
      const saved = meetingMarkSet.mock.calls.filter((call) => call[0].mark.note === 'note-a')
      expect(saved).toHaveLength(2)
    })
    await drain()
    liveMeetingMarks.flush(1000)
    liveMeetingMarks.add(1000, 'note-b', 6000)
    await drain()
    const stale = meetingMarkSet.mock.calls.filter((call) => call[0].mark.note === 'note-a')
    expect(stale).toHaveLength(2)
    expect(meetingMarkSet.mock.calls.some((call) => call[0].mark.note === 'note-b')).toBe(true)
    expect(liveMeetingMarks.pendingCount(1000)).toBe(1)
    expect(liveMeetingMarks.forMeeting(1000)).toEqual([{ t: 6000, note: 'note-b' }])
  })

  it('retries one in-flight rejection after the meeting changes, then stops', async () => {
    const resolvers: Array<(value: boolean) => void> = []
    const meetingMarkSet = stubMarkSet(
      () =>
        new Promise<boolean>((resolve) => {
          resolvers.push(resolve)
        })
    )
    liveMeetingMarks.add(1000, 'note-a', 5000)
    expect(meetingMarkSet).toHaveBeenCalledTimes(1)
    expect(liveMeetingMarks.pendingCount(1000)).toBe(0)
    liveMeetingMarks.add(2000, 'note-b', 9000)
    expect(meetingMarkSet).toHaveBeenCalledTimes(2)
    resolvers[0]?.(false)
    await drain()
    const old = (): MarkReport[] =>
      meetingMarkSet.mock.calls.map((call) => call[0]).filter((call) => call.startedAt === 1000)
    expect(old()).toHaveLength(2)
    resolvers[resolvers.length - 1]?.(false)
    await drain()
    liveMeetingMarks.flush(1000)
    liveMeetingMarks.add(2000, 'note-c', 9500)
    await drain()
    expect(old()).toHaveLength(2)
    expect(liveMeetingMarks.pendingCount(1000)).toBe(0)
    expect(liveMeetingMarks.forMeeting(2000).map((mark) => mark.note)).toEqual(['note-b', 'note-c'])
    await settle(resolvers)
  })

  it('keeps the mark pending when the bridge throws or is missing', () => {
    stubMarkSet(() => {
      throw new Error('bridge down')
    })
    expect(liveMeetingMarks.add(1000, 'note-a', 5000)).toEqual({ t: 5000, note: 'note-a' })
    expect(liveMeetingMarks.pendingCount(1000)).toBe(1)
    expect(liveMeetingMarks.forMeeting(1000)).toEqual([{ t: 5000, note: 'note-a' }])
    liveMeetingMarks.clear()
    vi.stubGlobal('window', {})
    expect(liveMeetingMarks.add(2000, 'note-b', 6000)).toEqual({ t: 6000, note: 'note-b' })
    expect(liveMeetingMarks.pendingCount(2000)).toBe(1)
    expect(liveMeetingMarks.pendingCount(1000)).toBe(0)
  })

  it('still reports the mark when a listener throws', () => {
    const meetingMarkSet = stubMarkSet(async () => true)
    const unsubscribe = liveMeetingMarks.subscribe(() => {
      throw new Error('listener failed')
    })
    try {
      expect(() => liveMeetingMarks.add(1000, 'note-a', 5000)).not.toThrow()
      expect(meetingMarkSet).toHaveBeenCalledTimes(1)
      expect(liveMeetingMarks.forMeeting(1000)).toEqual([{ t: 5000, note: 'note-a' }])
    } finally {
      unsubscribe()
    }
  })

  it('does not start a second send while the same note is already in flight', async () => {
    const resolvers: Array<(value: boolean) => void> = []
    const meetingMarkSet = stubMarkSet(
      () =>
        new Promise<boolean>((resolve) => {
          resolvers.push(resolve)
        })
    )
    liveMeetingMarks.add(1000, 'note-a', 5000)
    liveMeetingMarks.flush(1000)
    expect(meetingMarkSet).toHaveBeenCalledTimes(1)
    resolvers[0]?.(false)
    await drain()
    expect(liveMeetingMarks.pendingCount(1000)).toBe(1)
    liveMeetingMarks.flush(1000)
    liveMeetingMarks.flush(1000)
    expect(meetingMarkSet).toHaveBeenCalledTimes(2)
    resolvers[1]?.(true)
    await drain()
    expect(liveMeetingMarks.pendingCount(1000)).toBe(0)
    expect(liveMeetingMarks.forMeeting(1000)).toEqual([{ t: 5000, note: 'note-a' }])
  })

  it('ignores a flush or a count for an id that is not a meeting', () => {
    expect(() => liveMeetingMarks.flush(0)).not.toThrow()
    expect(() => liveMeetingMarks.flush(Number.NaN)).not.toThrow()
    expect(liveMeetingMarks.pendingCount(Number.NaN)).toBe(0)
    expect(liveMeetingMarks.pendingCount(0)).toBe(0)
  })

  it('does not queue a stale note after a newer note has landed', async () => {
    const resolvers: Array<(value: boolean) => void> = []
    const meetingMarkSet = stubMarkSet(
      () =>
        new Promise<boolean>((resolve) => {
          resolvers.push(resolve)
        })
    )
    liveMeetingMarks.add(1000, 'old', 5000)
    liveMeetingMarks.setNote(1000, 5000, 'new')
    expect(meetingMarkSet).toHaveBeenCalledTimes(2)
    resolvers[1]?.(true)
    await drain()
    resolvers[0]?.(false)
    await drain()
    expect(liveMeetingMarks.pendingCount(1000)).toBe(0)
    liveMeetingMarks.flush(1000)
    expect(meetingMarkSet).toHaveBeenCalledTimes(2)
    expect(liveMeetingMarks.forMeeting(1000)).toEqual([{ t: 5000, note: 'new' }])
  })

  it('treats a non-true result as a failed write, including a synchronous one', async () => {
    const meetingMarkSet = stubMarkSet(() => true)
    liveMeetingMarks.add(1000, 'note-a', 5000)
    await drain()
    expect(liveMeetingMarks.pendingCount(1000)).toBe(0)
    expect(liveMeetingMarks.forMeeting(1000)).toEqual([{ t: 5000, note: 'note-a' }])
    meetingMarkSet.mockImplementation(() => undefined as unknown as boolean)
    liveMeetingMarks.add(1000, 'note-b', 6000)
    await drain()
    expect(liveMeetingMarks.pendingCount(1000)).toBe(1)
    expect(meetingMarkSet).toHaveBeenCalledTimes(2)
  })

  it('keeps at most the mark cap of failed writes and drops the earliest instant', async () => {
    const resolvers: Array<(value: boolean) => void> = []
    const meetingMarkSet = stubMarkSet(
      () =>
        new Promise<boolean>((resolve) => {
          resolvers.push(resolve)
        })
    )
    for (let i = 0; i < MARKS_MAX + 1; i++) liveMeetingMarks.add(1000, 'n', 1000 + i)
    expect(meetingMarkSet).toHaveBeenCalledTimes(MARKS_MAX + 1)
    for (const resolve of resolvers) resolve(false)
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(1000)).toBe(MARKS_MAX))
    expect(liveMeetingMarks.forMeeting(1000)).toHaveLength(MARKS_MAX)
    expect(liveMeetingMarks.forMeeting(1000)[0]?.t).toBe(1001)
    const before = meetingMarkSet.mock.calls.length
    liveMeetingMarks.flush(1000)
    const retried = meetingMarkSet.mock.calls.slice(before).map((call) => call[0].mark.t)
    expect(retried).toHaveLength(MARKS_MAX)
    expect(retried).not.toContain(1000)
    expect(retried[0]).toBe(1001)
    await settle(resolvers)
  })

  it('gives an in-flight mark one last try when its meeting is left twice', async () => {
    const resolvers: Array<(value: boolean) => void> = []
    const meetingMarkSet = stubMarkSet(
      () =>
        new Promise<boolean>((resolve) => {
          resolvers.push(resolve)
        })
    )
    liveMeetingMarks.add(41000, 'note-a', 5000)
    liveMeetingMarks.add(42000, 'note-b', 8000)
    liveMeetingMarks.add(41000, 'note-c', 6000)
    liveMeetingMarks.add(43000, 'note-d', 8500)
    const notes = (): string[] => meetingMarkSet.mock.calls.map((call) => call[0].mark.note)
    expect(notes().filter((note) => note === 'note-a')).toEqual(['note-a'])
    resolvers[0]?.(false)
    await vi.waitFor(() => expect(notes().filter((note) => note === 'note-a')).toEqual(['note-a', 'note-a']))
    resolvers[resolvers.length - 1]?.(false)
    await drain()
    const sent = notes().filter((note) => note === 'note-a').length
    liveMeetingMarks.flush(41000)
    liveMeetingMarks.add(43000, 'note-e', 8600)
    await drain()
    expect(notes().filter((note) => note === 'note-a')).toHaveLength(sent)
    expect(liveMeetingMarks.pendingCount(41000)).toBe(0)
    expect(liveMeetingMarks.forMeeting(41000)).toEqual([])
    for (let guard = 0; guard < 6; guard++) {
      const batch = resolvers.splice(0, resolvers.length)
      if (batch.length === 0) break
      for (const resolve of batch) resolve(false)
      await drain()
    }
  })

  it('still makes the last save attempt when a listener clears the meeting during add', () => {
    let calls = 0
    stubMarkSet(() => {
      calls += 1
      throw new Error('bridge down')
    })
    const unsubscribe = liveMeetingMarks.subscribe(() => {
      if (liveMeetingMarks.get()) liveMeetingMarks.clear()
    })
    expect(() => liveMeetingMarks.add(51000, 'note-a', 5000)).not.toThrow()
    unsubscribe()
    expect(calls).toBe(2)
    expect(liveMeetingMarks.pendingCount(51000)).toBe(0)
    expect(liveMeetingMarks.get()).toBeNull()
    expect(liveMeetingMarks.forMeeting(51000)).toEqual([])
  })

  it('retries an in-flight refusal once when a listener clears that meeting', async () => {
    const meetingMarkSet = stubMarkSet(async () => false)
    const unsubscribe = liveMeetingMarks.subscribe(() => {
      if (liveMeetingMarks.get()) liveMeetingMarks.clear()
    })
    liveMeetingMarks.add(52000, 'note-a', 5000)
    unsubscribe()
    await vi.waitFor(() => expect(meetingMarkSet).toHaveBeenCalledTimes(2))
    await drain()
    expect(meetingMarkSet.mock.calls.map((call) => call[0].mark.note)).toEqual(['note-a', 'note-a'])
    expect(liveMeetingMarks.pendingCount(52000)).toBe(0)
    expect(liveMeetingMarks.get()).toBeNull()
  })

  it('retries a refused note once when a listener clears during setNote', async () => {
    const meetingMarkSet = stubMarkSet(async () => true)
    liveMeetingMarks.add(53000, 'note-a', 5000)
    await drain()
    expect(liveMeetingMarks.pendingCount(53000)).toBe(0)
    meetingMarkSet.mockImplementation(async () => false)
    const unsubscribe = liveMeetingMarks.subscribe(() => {
      if (liveMeetingMarks.get()) liveMeetingMarks.clear()
    })
    liveMeetingMarks.setNote(53000, 5000, 'note-b')
    unsubscribe()
    await vi.waitFor(() => expect(meetingMarkSet).toHaveBeenCalledTimes(3))
    await drain()
    expect(meetingMarkSet.mock.calls.map((call) => call[0].mark.note)).toEqual(['note-a', 'note-b', 'note-b'])
    expect(liveMeetingMarks.pendingCount(53000)).toBe(0)
    expect(liveMeetingMarks.get()).toBeNull()
  })

  it('does not put a stale note back when that write fails after a newer note was sent', async () => {
    const resolvers: Array<(value: boolean) => void> = []
    const meetingMarkSet = stubMarkSet(
      () =>
        new Promise<boolean>((resolve) => {
          resolvers.push(resolve)
        })
    )
    liveMeetingMarks.add(54000, 'old', 5000)
    liveMeetingMarks.setNote(54000, 5000, 'new')
    expect(meetingMarkSet).toHaveBeenCalledTimes(2)
    resolvers[0]?.(false)
    await drain()
    expect(liveMeetingMarks.pendingCount(54000)).toBe(0)
    resolvers[1]?.(false)
    await drain()
    expect(liveMeetingMarks.pendingCount(54000)).toBe(1)
    liveMeetingMarks.flush(54000)
    const sent = meetingMarkSet.mock.calls.map((call) => call[0].mark.note)
    expect(sent.filter((note) => note === 'old')).toEqual(['old'])
    expect(sent.filter((note) => note === 'new').length).toBeGreaterThanOrEqual(2)
    expect(liveMeetingMarks.forMeeting(54000)).toEqual([{ t: 5000, note: 'new' }])
    resolvers[resolvers.length - 1]?.(true)
    await drain()
    expect(liveMeetingMarks.pendingCount(54000)).toBe(0)
  })

  it('keeps a synchronously refused mark pending and still shows it in Review', async () => {
    const meetingMarkSet = stubMarkSet(() => false)
    expect(liveMeetingMarks.add(55000, 'note-a', 5000)).toEqual({ t: 5000, note: 'note-a' })
    await drain()
    expect(meetingMarkSet).toHaveBeenCalledTimes(1)
    expect(liveMeetingMarks.pendingCount(55000)).toBe(1)
    expect(liveMeetingMarks.forMeeting(55000)).toEqual([{ t: 5000, note: 'note-a' }])
  })

  it('retries a rejected empty note and then drops it from the pending list', async () => {
    const meetingMarkSet = stubMarkSet(async () => false)
    liveMeetingMarks.add(56000, '   ', 5000)
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(56000)).toBe(1))
    meetingMarkSet.mockResolvedValue(true)
    liveMeetingMarks.flush(56000)
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(56000)).toBe(0))
    expect(meetingMarkSet.mock.calls.map((call) => call[0].mark)).toEqual([
      { t: 5000, note: '' },
      { t: 5000, note: '' }
    ])
    expect(liveMeetingMarks.forMeeting(56000)).toEqual([{ t: 5000, note: '' }])
  })

  it('treats a non-boolean success value as a failed write', async () => {
    stubMarkSet(async () => 'true' as unknown as boolean)
    liveMeetingMarks.add(57000, 'note-a', 5000)
    await drain()
    expect(liveMeetingMarks.pendingCount(57000)).toBe(1)
    expect(liveMeetingMarks.forMeeting(57000)).toEqual([{ t: 5000, note: 'note-a' }])
  })

  it('ignores a flush or a count for an id that cannot be a meeting', () => {
    expect(() => liveMeetingMarks.flush(Number.POSITIVE_INFINITY)).not.toThrow()
    expect(() => liveMeetingMarks.flush(-1)).not.toThrow()
    expect(liveMeetingMarks.pendingCount(Number.POSITIVE_INFINITY)).toBe(0)
    expect(liveMeetingMarks.pendingCount(-1)).toBe(0)
    expect(liveMeetingMarks.add(Number.POSITIVE_INFINITY, 'note-a', 5000)).toBeNull()
  })

  it('retries a synchronously refused mark on an immediate flush', () => {
    const meetingMarkSet = stubMarkSet(() => false)
    expect(liveMeetingMarks.add(58000, 'note-a', 5000)).toEqual({ t: 5000, note: 'note-a' })
    expect(liveMeetingMarks.pendingCount(58000)).toBe(1)
    expect(liveMeetingMarks.forMeeting(58000)).toEqual([{ t: 5000, note: 'note-a' }])
    meetingMarkSet.mockReturnValue(true)
    liveMeetingMarks.flush(58000)
    expect(meetingMarkSet).toHaveBeenCalledTimes(2)
    expect(meetingMarkSet.mock.calls.map((call) => call[0].mark)).toEqual([
      { t: 5000, note: 'note-a' },
      { t: 5000, note: 'note-a' }
    ])
    expect(liveMeetingMarks.pendingCount(58000)).toBe(0)
    expect(liveMeetingMarks.forMeeting(58000)).toEqual([{ t: 5000, note: 'note-a' }])
  })

  it('drops a synchronously refused mark when a listener clears that meeting', () => {
    const meetingMarkSet = stubMarkSet(() => false)
    const unsubscribe = liveMeetingMarks.subscribe(() => {
      if (liveMeetingMarks.get()) liveMeetingMarks.clear()
    })
    liveMeetingMarks.add(59000, 'note-a', 5000)
    unsubscribe()
    expect(meetingMarkSet.mock.calls.map((call) => call[0].mark.note)).toEqual(['note-a', 'note-a'])
    expect(liveMeetingMarks.pendingCount(59000)).toBe(0)
    expect(liveMeetingMarks.get()).toBeNull()
    expect(liveMeetingMarks.forMeeting(59000)).toEqual([])
  })

  it('retries an earlier pending mark before the edited note', async () => {
    const meetingMarkSet = stubMarkSet(async () => false)
    liveMeetingMarks.add(1000, 'earlier', 5000)
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(1000)).toBe(1))
    liveMeetingMarks.add(1000, 'later', 7000)
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(1000)).toBe(2))
    meetingMarkSet.mockResolvedValue(true)
    liveMeetingMarks.setNote(1000, 7000, '  later edited ')
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(1000)).toBe(0))
    expect(meetingMarkSet.mock.calls.map((call) => call[0].mark)).toEqual([
      { t: 5000, note: 'earlier' },
      { t: 5000, note: 'earlier' },
      { t: 7000, note: 'later' },
      { t: 5000, note: 'earlier' },
      { t: 7000, note: 'later edited' }
    ])
    expect(liveMeetingMarks.forMeeting(1000)).toEqual([
      { t: 5000, note: 'earlier' },
      { t: 7000, note: 'later edited' }
    ])
  })

  it('replaces a pending instant with the newest note and does not resend the stale one', async () => {
    const meetingMarkSet = stubMarkSet(async () => false)
    liveMeetingMarks.add(1000, 'stale', 5000)
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(1000)).toBe(1))
    meetingMarkSet.mockResolvedValue(true)
    liveMeetingMarks.add(1000, '  fresh  ', 5000)
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(1000)).toBe(0))
    expect(meetingMarkSet.mock.calls.map((call) => call[0].mark)).toEqual([
      { t: 5000, note: 'stale' },
      { t: 5000, note: 'fresh' }
    ])
    expect(liveMeetingMarks.forMeeting(1000)).toEqual([{ t: 5000, note: 'fresh' }])
  })

  it('retries a rejected note in its cleaned form', async () => {
    const meetingMarkSet = stubMarkSet(async () => false)
    const cleaned = 'n'.repeat(MARK_NOTE_MAX)
    liveMeetingMarks.add(1000, `  ${cleaned}extra`, 5000)
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(1000)).toBe(1))
    expect(liveMeetingMarks.forMeeting(1000)).toEqual([{ t: 5000, note: cleaned }])
    meetingMarkSet.mockResolvedValue(true)
    liveMeetingMarks.flush(1000)
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(1000)).toBe(0))
    expect(meetingMarkSet.mock.calls.map((call) => call[0].mark.note)).toEqual([cleaned, cleaned])
    expect(liveMeetingMarks.forMeeting(1000)).toEqual([{ t: 5000, note: cleaned }])
  })

  it('keeps a mark pending when flush itself fails, and does not throw', () => {
    const meetingMarkSet = stubMarkSet(() => {
      throw new Error('bridge down')
    })
    expect(liveMeetingMarks.add(1000, 'note-a', 5000)).toEqual({ t: 5000, note: 'note-a' })
    expect(liveMeetingMarks.pendingCount(1000)).toBe(1)
    expect(() => liveMeetingMarks.flush(1000)).not.toThrow()
    expect(meetingMarkSet).toHaveBeenCalledTimes(2)
    expect(liveMeetingMarks.pendingCount(1000)).toBe(1)
    expect(liveMeetingMarks.forMeeting(1000)).toEqual([{ t: 5000, note: 'note-a' }])
  })

  it('does not drop other pending marks when setNote names an instant that is not live', async () => {
    const meetingMarkSet = stubMarkSet(async () => false)
    liveMeetingMarks.add(1000, 'note-a', 5000)
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(1000)).toBe(1))
    liveMeetingMarks.setNote(1000, 99999, 'nope')
    await drain()
    expect(meetingMarkSet).toHaveBeenCalledTimes(1)
    expect(liveMeetingMarks.pendingCount(1000)).toBe(1)
    expect(liveMeetingMarks.forMeeting(1000)).toEqual([{ t: 5000, note: 'note-a' }])
  })

  it('does not retry a mark the live list has dropped', async () => {
    const meetingMarkSet = stubMarkSet(async () => false)
    for (let i = 0; i < MARKS_MAX; i++) liveMeetingMarks.add(61000, 'n', 3000 + i)
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(61000)).toBe(MARKS_MAX))
    const evicted = 3000
    expect(liveMeetingMarks.forMeeting(61000)[0]?.t).toBe(evicted)
    const before = meetingMarkSet.mock.calls.length
    const kept = 3000 + MARKS_MAX
    liveMeetingMarks.add(61000, 'n', kept)
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(61000)).toBe(MARKS_MAX))
    await drain()
    const duringAdd = meetingMarkSet.mock.calls.slice(before).map((call) => call[0].mark.t)
    expect(duringAdd).toContain(kept)
    expect(duringAdd).not.toContain(evicted)
    expect(liveMeetingMarks.forMeeting(61000).some((mark) => mark.t === evicted)).toBe(false)
    meetingMarkSet.mockResolvedValue(true)
    const flushFrom = meetingMarkSet.mock.calls.length
    liveMeetingMarks.flush(61000)
    const flushed = meetingMarkSet.mock.calls.slice(flushFrom).map((call) => call[0].mark.t)
    expect(flushed).toHaveLength(MARKS_MAX)
    expect(flushed).not.toContain(evicted)
    expect(flushed).toContain(kept)
    await vi.waitFor(() => expect(liveMeetingMarks.pendingCount(61000)).toBe(0))
  })

  it('rejects an instant the file cannot store and keeps the current meeting', () => {
    const meetingMarkSet = stubMarkSet(() => true)
    expect(liveMeetingMarks.add(1000, 'note-a', 5000)).toEqual({ t: 5000, note: 'note-a' })
    expect(liveMeetingMarks.add(2000, 'note-b', Number.NaN)).toBeNull()
    expect(liveMeetingMarks.add(1000, 'note-c', 0)).toBeNull()
    expect(liveMeetingMarks.add(1000, 'note-d', -4)).toBeNull()
    expect(liveMeetingMarks.add(1000, 'note-e', Number.POSITIVE_INFINITY)).toBeNull()
    expect(meetingMarkSet).toHaveBeenCalledTimes(1)
    expect(liveMeetingMarks.get()?.startedAt).toBe(1000)
    expect(liveMeetingMarks.forMeeting(1000)).toEqual([{ t: 5000, note: 'note-a' }])
    expect(liveMeetingMarks.pendingCount(1000)).toBe(0)
    expect(liveMeetingMarks.add(1000, 'note-f', 1.9)).toEqual({ t: 2, note: 'note-f' })
    expect(meetingMarkSet).toHaveBeenCalledTimes(2)
    expect(liveMeetingMarks.forMeeting(1000)).toEqual([
      { t: 2, note: 'note-f' },
      { t: 5000, note: 'note-a' }
    ])
  })
})
