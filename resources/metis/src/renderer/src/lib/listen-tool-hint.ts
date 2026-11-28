import { END_MEETING_LABEL } from '@shared/meeting-labels'

/** The listen control keeps this name. The hover hint can say more when a microphone is missing. */
export const START_LISTENING_LABEL = 'Start listening'

export const NO_MICROPHONE_NOTE = 'No microphone was found. Connect one first.'
export const NO_SPEAKER_NOTE = 'No speaker was found.'
export const NO_AUDIO_DEVICE_NOTE = 'No microphone or speaker was found.'

/** True when Listen stopped because the chosen source has no device. */
export function isListenDeviceNotice(message: string | null | undefined): boolean {
  return message === NO_MICROPHONE_NOTE || message === NO_SPEAKER_NOTE || message === NO_AUDIO_DEVICE_NOTE
}

/** True only after the device list says there is no microphone. */
export function listenNeedsAMicrophone(microphoneCount: number | null): boolean {
  return microphoneCount === 0
}

/** What the listen control shows on hover. Unknown device counts keep the plain name. */
export function listenToolVisibleHint(
  listening: boolean,
  microphoneCount: number | null,
  source: 'mic' | 'system' | 'both' = 'both',
  devices: { input: number; output: number } | null = null
): string {
  if (listening) return END_MEETING_LABEL
  if (devices) {
    return listenDeviceBlock(source, devices) ?? START_LISTENING_LABEL
  }
  if (listenNeedsAMicrophone(microphoneCount) && source !== 'system') return NO_MICROPHONE_NOTE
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
  if (source === 'mic') return noMic ? NO_MICROPHONE_NOTE : null
  if (source === 'system') return noSpeaker ? NO_SPEAKER_NOTE : null
  if (noMic && noSpeaker) return NO_AUDIO_DEVICE_NOTE
  return null
}
