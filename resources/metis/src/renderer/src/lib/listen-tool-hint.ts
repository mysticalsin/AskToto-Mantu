import { END_MEETING_LABEL } from '@shared/meeting-labels'

/** The listen control keeps this name. The hover hint can say more when a microphone is missing. */
export const START_LISTENING_LABEL = 'Start listening'

/** True only after the device list says there is no microphone. */
export function listenNeedsAMicrophone(microphoneCount: number | null): boolean {
  return microphoneCount === 0
}

/** What the listen control shows on hover. Unknown device counts keep the plain name. */
export function listenToolVisibleHint(listening: boolean, microphoneCount: number | null): string {
  if (listening) return END_MEETING_LABEL
  if (listenNeedsAMicrophone(microphoneCount)) return 'No microphone was found. Connect one first.'
  return START_LISTENING_LABEL
}
