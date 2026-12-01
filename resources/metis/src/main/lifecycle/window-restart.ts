import { isMeetingActivePhase, type MeetingPhase } from '@shared/meeting-phase'

export interface WindowRestartCaptureState {
  meetingPhase: MeetingPhase
  loopbackArmed: boolean
  cloudSttActive: boolean
}

export function captureActiveForWindowRestart(state: WindowRestartCaptureState): boolean {
  return isMeetingActivePhase(state.meetingPhase) || state.loopbackArmed || state.cloudSttActive
}

/**
 * What pauses an optional download (the on-device speech pack, local models): the same capture owners, minus a setup
 * self-test. The self-test arms the loopback for a few seconds to hear a tone and records nothing, so it must not
 * count as a meeting. Real meeting capture still pauses the transfer.
 */
export function captureActiveForDownloads(state: WindowRestartCaptureState & { audioSelfTest: boolean }): boolean {
  return captureActiveForWindowRestart({
    ...state,
    loopbackArmed: state.loopbackArmed && !state.audioSelfTest
  })
}
