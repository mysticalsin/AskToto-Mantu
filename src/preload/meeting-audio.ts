import type { IpcRenderer } from 'electron'
import {
  MEETING_AUDIO_IPC,
  MeetingAudioBeginResultSchema,
  MeetingAudioChunkResultSchema,
  MeetingAudioStatusSchema,
  NO_MEETING_AUDIO_STATUS,
  type MeetingAudioChunk,
  type MeetingAudioStatus
} from '../shared/meeting-audio'

/** The temporary meeting-audio bridge. Every reply is validated here; a malformed one becomes "off" / "none". */
export function createMeetingAudioPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  meetingAudio: {
    begin(startedAt: number): Promise<boolean>
    chunk(chunk: MeetingAudioChunk): Promise<boolean>
    status(file: string): Promise<MeetingAudioStatus>
  }
} {
  return {
    meetingAudio: {
      async begin(startedAt) {
        try {
          const parsed = MeetingAudioBeginResultSchema.safeParse(await ipc.invoke(MEETING_AUDIO_IPC.begin, { startedAt }))
          return parsed.success && parsed.data.enabled
        } catch {
          return false
        }
      },
      async chunk(chunk) {
        try {
          const parsed = MeetingAudioChunkResultSchema.safeParse(await ipc.invoke(MEETING_AUDIO_IPC.chunk, chunk))
          return parsed.success && parsed.data.keep
        } catch {
          return false
        }
      },
      async status(file) {
        try {
          const parsed = MeetingAudioStatusSchema.safeParse(await ipc.invoke(MEETING_AUDIO_IPC.status, { file }))
          return parsed.success ? parsed.data : NO_MEETING_AUDIO_STATUS
        } catch {
          return NO_MEETING_AUDIO_STATUS
        }
      }
    }
  }
}
