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

/**
 * Why Listen must not start. Null when the device list is still unknown, or when one side of the
 * chosen source can still be heard. A known empty list does not open a meeting.
 */
export function listenDeviceBlock(
  source: 'mic' | 'system' | 'both',
  devices: { input: number; output: number } | null
): string | null {
  if (!devices) return null
  const noMic = devices.input === 0
  const noSpeaker = devices.output === 0
  if (source === 'mic') return noMic ? 'No microphone was found. Connect one first.' : null
  if (source === 'system') return noSpeaker ? 'No speaker was found.' : null
  if (noMic && noSpeaker) return 'No microphone or speaker was found.'
  return null
}
