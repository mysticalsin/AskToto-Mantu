import type { IpcRenderer } from 'electron'
import {
  MEETING_MARKS_IPC,
  MeetingMarkSetSchema,
  MeetingNotesSetSchema,
  type MeetingMarkSet,
  type MeetingNotesSet
} from '../shared/meeting-marks'

/** The renderer's reports of marked moments and scratchpad notes. Validated here and again in main; never throws, a
 *  refusal is false. */
export function createMeetingMarksPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  meetingMarkSet(report: MeetingMarkSet): Promise<boolean>
  meetingNotesSet(report: MeetingNotesSet): Promise<boolean>
} {
  const send = async (channel: string, parsed: { success: boolean; data?: unknown }): Promise<boolean> => {
    if (!parsed.success) return false
    try {
      return (await ipc.invoke(channel, parsed.data)) === true
    } catch {
      return false
    }
  }
  return {
    meetingMarkSet: (report) => send(MEETING_MARKS_IPC.set, MeetingMarkSetSchema.safeParse(report)),
    meetingNotesSet: (report) => send(MEETING_MARKS_IPC.notes, MeetingNotesSetSchema.safeParse(report))
  }
}
