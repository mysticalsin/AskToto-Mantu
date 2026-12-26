import type { IpcRenderer } from 'electron'
import { MEETING_MARKS_IPC, MeetingMarkSetSchema, type MeetingMarkSet } from '../shared/meeting-marks'

/** The renderer's report of one marked moment. Validated here and again in main; never throws, a refusal is false. */
export function createMeetingMarksPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  meetingMarkSet(report: MeetingMarkSet): Promise<boolean>
} {
  return {
    async meetingMarkSet(report) {
      const parsed = MeetingMarkSetSchema.safeParse(report)
      if (!parsed.success) return false
      try {
        return (await ipc.invoke(MEETING_MARKS_IPC.set, parsed.data)) === true
      } catch {
        return false
      }
    }
  }
}
