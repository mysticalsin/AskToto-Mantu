import { describe, expect, it } from 'vitest'
import {
  COACH_NEWS_GAP,
  CoachMeetingContextSchema,
  coachMeetingFileOk,
  noHistoryLine
} from './meeting-context'

describe('coach meeting context contract', () => {
  it('names the empty account in one calm line and never a fake fact', () => {
    expect(noHistoryLine('Northwind Example')).toBe('No history with Northwind Example yet')
    expect(noHistoryLine('  Northwind Example  ')).toBe('No history with Northwind Example yet')
    expect(noHistoryLine('')).toBeNull()
    expect(noHistoryLine('   ')).toBeNull()
  })

  it('accepts a meeting basename and refuses a path, a blank and a non-note', () => {
    expect(coachMeetingFileOk('2026-11-29-northwind-example.md')).toBe(true)
    expect(coachMeetingFileOk('2026-11-29-northwind-example.md ')).toBe(false)
    expect(coachMeetingFileOk('..\\2026-11-29-northwind-example.md')).toBe(false)
    expect(coachMeetingFileOk('../2026-11-29-northwind-example.md')).toBe(false)
    expect(coachMeetingFileOk('C:\\Meetings\\note.md')).toBe(false)
    expect(coachMeetingFileOk('/tmp/note.md')).toBe(false)
    expect(coachMeetingFileOk('note.txt')).toBe(false)
    expect(coachMeetingFileOk('')).toBe(false)
    expect(coachMeetingFileOk('.md')).toBe(false)
  })

  it('rejects a context that invents a field or drops the company on an empty account', () => {
    const none = CoachMeetingContextSchema.parse({
      kind: 'none',
      company: 'Northwind Example',
      line: 'No history with Northwind Example yet',
      newsGap: COACH_NEWS_GAP
    })
    expect(none.kind).toBe('none')
    expect(CoachMeetingContextSchema.safeParse({ kind: 'none', company: 'X', line: 'hi' }).success).toBe(false)
    expect(CoachMeetingContextSchema.safeParse({ kind: 'ready', company: 'X' }).success).toBe(false)
    expect(CoachMeetingContextSchema.safeParse({ kind: 'unavailable', extra: true }).success).toBe(false)
  })
})
