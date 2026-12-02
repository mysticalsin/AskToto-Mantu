import { beforeEach, describe, expect, it } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import { MEETING_MARKS_IPC } from '@shared/meeting-marks'
import { meetingMarksFor, resetMeetingMarks } from '../features/meetings/meeting-marks-store'
import { registerMeetingMarksIpc } from './meeting-marks-ipc'

function setup(auth = true) {
  const handlers = new Map<string, (e: IpcMainInvokeEvent, raw: unknown) => unknown>()
  registerMeetingMarksIpc({
    ipcMain: { handle: (c, h) => void handlers.set(c, h as never), removeHandler: (c) => void handlers.delete(c) },
    assertMainWindow: () => undefined,
    requireAuth: () => auth
  })
  return (raw: unknown) => handlers.get(MEETING_MARKS_IPC.set)?.({} as IpcMainInvokeEvent, raw)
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
