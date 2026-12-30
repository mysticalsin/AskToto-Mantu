import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { MEETING_MARKS_IPC, MeetingMarkSetSchema, MeetingNotesSetSchema } from '@shared/meeting-marks'
import { setMeetingMark, setMeetingNotes } from '../features/meetings/meeting-marks-store'

interface MeetingMarksIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle' | 'removeHandler'>
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  requireAuth: () => boolean
}

/**
 * A marked moment from the meeting bar: an instant and a one-line note, kept for the saved meeting. Main validates the
 * strict payload and answers a plain boolean; it can neither start, stop nor change a meeting.
 */
export function registerMeetingMarksIpc(deps: MeetingMarksIpcDependencies): () => void {
  deps.ipcMain.handle(MEETING_MARKS_IPC.set, (event, raw): boolean => {
    deps.assertMainWindow(event)
    const parsed = MeetingMarkSetSchema.safeParse(raw)
    if (!deps.requireAuth() || !parsed.success) return false
    setMeetingMark(parsed.data.startedAt, parsed.data.mark)
    return true
  })
  deps.ipcMain.handle(MEETING_MARKS_IPC.notes, (event, raw): boolean => {
    deps.assertMainWindow(event)
    const parsed = MeetingNotesSetSchema.safeParse(raw)
    if (!deps.requireAuth() || !parsed.success) return false
    setMeetingNotes(parsed.data.startedAt, parsed.data.notes)
    return true
  })
  return () => {
    try {
      deps.ipcMain.removeHandler(MEETING_MARKS_IPC.set)
      deps.ipcMain.removeHandler(MEETING_MARKS_IPC.notes)
    } catch {
      // Already absent on shutdown.
    }
  }
}
