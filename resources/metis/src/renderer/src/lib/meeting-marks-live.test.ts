import { afterEach, describe, expect, it, vi } from 'vitest'
import { lineAtMark } from '../components/review/ReviewMarks'
import { liveMeetingMarks } from './meeting-marks-live'

afterEach(() => {
  liveMeetingMarks.clear()
  vi.unstubAllGlobals()
})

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
})
