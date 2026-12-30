import type { IpcRenderer } from 'electron'
import { IPC, type MeetingActiveAttendeesResult } from '../shared/ipc'
import { RENAME_SPEAKER_IPC } from '../shared/speaker-rename'

export function createMeetingAttendeesPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  meetingActiveAttendees(startedAt?: number): Promise<MeetingActiveAttendeesResult>
  correctSpeakerName(cluster: string, name: string): Promise<boolean>
  renameSavedSpeaker(file: string, from: string, to: string): Promise<{ ok: boolean; error?: string }>
} {
  return {
    async meetingActiveAttendees(startedAt?: number): Promise<MeetingActiveAttendeesResult> {
      try {
        const res = (await ipc.invoke(
          IPC.meetingActiveAttendees,
          startedAt
        )) as Partial<MeetingActiveAttendeesResult> | null
        const operatorName = typeof res?.operatorName === 'string' ? res.operatorName : null
        const attendees = Array.isArray(res?.attendees)
          ? res.attendees.filter((item): item is string => typeof item === 'string')
          : []
        return { operatorName, attendees }
      } catch {
        return { operatorName: null, attendees: [] }
      }
    },
    async correctSpeakerName(cluster: string, name: string): Promise<boolean> {
      if (typeof cluster !== 'string' || typeof name !== 'string') return false
      try {
        return (await ipc.invoke(IPC.speakerCorrect, { cluster, name })) === true
      } catch {
        return false
      }
    },
    renameSavedSpeaker: (file: string, from: string, to: string) => ipc.invoke(RENAME_SPEAKER_IPC, { file, from, to })
  }
}
