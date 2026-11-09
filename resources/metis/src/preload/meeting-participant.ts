import type { IpcRenderer } from 'electron'
import {
  MEETING_PARTICIPANT_IPC,
  type MeetingParticipantActionResult,
  type MeetingParticipantReadModel,
  type MeetingParticipantRegisterRequest,
  type MeetingParticipantRegisterResult
} from '../shared/meeting-participant/ipc'

/** CAP-41 bridge: the read model plus register, withdraw and stop-and-delete. No UI consumes it yet. */
export function createMeetingParticipantPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  getMeetingParticipant(): Promise<MeetingParticipantReadModel>
  registerMeetingParticipant(request: MeetingParticipantRegisterRequest): Promise<MeetingParticipantRegisterResult>
  withdrawMeetingParticipant(meetingKey: string): Promise<MeetingParticipantActionResult>
  deleteMeetingParticipant(meetingKey: string): Promise<MeetingParticipantActionResult>
} {
  return {
    getMeetingParticipant: () => ipc.invoke(MEETING_PARTICIPANT_IPC.readModel),
    registerMeetingParticipant: (request) => ipc.invoke(MEETING_PARTICIPANT_IPC.register, request),
    withdrawMeetingParticipant: (meetingKey) => ipc.invoke(MEETING_PARTICIPANT_IPC.withdraw, { meetingKey }),
    deleteMeetingParticipant: (meetingKey) => ipc.invoke(MEETING_PARTICIPANT_IPC.deleteMeeting, { meetingKey })
  }
}
