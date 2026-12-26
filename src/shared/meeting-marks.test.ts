import { describe, expect, it } from 'vitest'
import { cleanMarkNote, MARK_NOTE_MAX, MARKS_MAX, MeetingMarkSetSchema, withMark } from './meeting-marks'

describe('meeting marks', () => {
  it('keeps a note to one trimmed line within the cap', () => {
    expect(cleanMarkNote('  budget \n question  ')).toBe('budget question')
    expect(cleanMarkNote('x'.repeat(500))).toHaveLength(MARK_NOTE_MAX)
    expect(cleanMarkNote(42)).toBe('')
  })
  it('adds in time order and replaces the note at the same instant', () => {
    const a = withMark([], { t: 2000, note: '' })
    const b = withMark(a, { t: 1000, note: 'first' })
    expect(b.map((m) => m.t)).toEqual([1000, 2000])
    expect(withMark(b, { t: 2000, note: 'now with a note' })[1]).toEqual({ t: 2000, note: 'now with a note' })
  })
  it('is bounded', () => {
    let marks: ReturnType<typeof withMark> = []
    for (let i = 1; i <= MARKS_MAX + 20; i++) marks = withMark(marks, { t: i, note: '' })
    expect(marks).toHaveLength(MARKS_MAX)
  })
  it('refuses a report with extra fields, a long note or no meeting start', () => {
    expect(MeetingMarkSetSchema.safeParse({ startedAt: 5, mark: { t: 6, note: '' } }).success).toBe(true)
    expect(MeetingMarkSetSchema.safeParse({ startedAt: 5, mark: { t: 6, note: 'x'.repeat(121) } }).success).toBe(false)
    expect(MeetingMarkSetSchema.safeParse({ startedAt: 5, mark: { t: 6, note: '', text: 'transcript' } }).success).toBe(false)
    expect(MeetingMarkSetSchema.safeParse({ mark: { t: 6, note: '' } }).success).toBe(false)
  })
})
