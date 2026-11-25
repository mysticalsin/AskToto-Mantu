export interface WindowRestartCaptureState {
  listeningActive: boolean
  audioArmed: boolean
  legacyListeningActive: boolean
  cloudSttActive: boolean
}

export function captureActiveForWindowRestart(state: WindowRestartCaptureState): boolean {
  return state.listeningActive || state.audioArmed || state.legacyListeningActive || state.cloudSttActive
}

/**
 * What pauses an optional download (the on-device speech pack, local models): the same capture owners, minus a setup
 * self-test. The self-test arms the loopback for a few seconds to hear a tone and records nothing, so it must not
 * count as a meeting. Real meeting capture still pauses the transfer.
 */
export function captureActiveForDownloads(state: WindowRestartCaptureState & { audioSelfTest: boolean }): boolean {
  return captureActiveForWindowRestart({ ...state, audioArmed: state.audioArmed && !state.audioSelfTest })
}
