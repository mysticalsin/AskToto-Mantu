import { ipcRenderer } from 'electron'
import { IPC } from '@shared/ipc'
import type { MeetingPhaseSnapshot, MeetingPhaseTransitionRequest } from '@shared/meeting-phase'

type Unsub = () => void

export function meetingPhasePreload(
  sub: <T>(channel: string, cb: (payload: T) => void) => Unsub
): {
  getMeetingPhase(): Promise<MeetingPhaseSnapshot | null>
  transitionMeetingPhase(request: MeetingPhaseTransitionRequest): Promise<boolean>
  onMeetingPhaseChanged(cb: (snapshot: MeetingPhaseSnapshot) => void): Unsub
} {
  return {
    getMeetingPhase: () => ipcRenderer.invoke(IPC.meetingPhaseGet),
    transitionMeetingPhase: (request) => ipcRenderer.invoke(IPC.meetingPhaseTransition, request),
    onMeetingPhaseChanged: (cb) => sub(IPC.meetingPhaseChanged, cb)
  }
}
