import { beforeEach, describe, expect, it } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import { MEETING_MARKS_IPC } from '@shared/meeting-marks'
import { meetingMarksFor, meetingNotesFor, resetMeetingMarks } from '../features/meetings/meeting-marks-store'
import { registerMeetingMarksIpc } from './meeting-marks-ipc'

function setup(auth = true, channel: string = MEETING_MARKS_IPC.set) {
  const handlers = new Map<string, (e: IpcMainInvokeEvent, raw: unknown) => unknown>()
  registerMeetingMarksIpc({
    ipcMain: { handle: (c, h) => void handlers.set(c, h as never), removeHandler: (c) => void handlers.delete(c) },
    assertMainWindow: () => undefined,
    requireAuth: () => auth
  })
  return (raw: unknown) => handlers.get(channel)?.({} as IpcMainInvokeEvent, raw)
}
beforeEach(resetMeetingMarks)

describe('meeting marks IPC', () => {
  it('stores a valid mark for the meeting', () => {
    expect(setup()({ startedAt: 10, mark: { t: 20, note: 'renewal' } })).toBe(true)
    expect(meetingMarksFor(10)).toEqual([{ t: 20, note: 'renewal' }])
  })
  it('refuses a bad payload or a signed-out owner and stores nothing', () => {
    expect(setup()({ startedAt: 10, mark: { t: 20, note: 'x', text: 'leak' } })).toBe(false)
    expect(setup(false)({ startedAt: 10, mark: { t: 20, note: '' } })).toBe(false)
    expect(meetingMarksFor(10)).toEqual([])
  })
})

describe('scratchpad notes IPC', () => {
  const notesHandler = (auth = true) => setup(auth, MEETING_MARKS_IPC.notes)

  it('keeps the whole list of a meeting and refuses a signed-out owner or a bad payload', () => {
    expect(notesHandler()({ startedAt: 10, notes: ['one', 'two'] })).toBe(true)
    expect(meetingNotesFor(10)).toEqual(['one', 'two'])
    expect(notesHandler(false)({ startedAt: 11, notes: ['one'] })).toBe(false)
    expect(notesHandler()({ startedAt: 11, notes: ['two\nlines'] })).toBe(false)
    expect(meetingNotesFor(11)).toEqual([])
  })
})
