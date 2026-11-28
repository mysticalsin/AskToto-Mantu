/** The saved acknowledgement. With nothing to hear, it does not say a recording is happening. */
export function recordingAcknowledgement(noAudio: boolean): string {
  if (noAudio) return 'No microphone or speaker was found, so there is no recording to acknowledge.'
  return 'Your acknowledgement that you follow company policy and the law when recording.'
}

/** The recording reminder. With nothing to hear, Listen cannot start, so the reminder cannot show. */
export function consentReminderDesc(noAudio: boolean): string {
  if (noAudio) return 'No microphone or speaker was found, so the recording reminder cannot show.'
  return 'Show the "other participants are being recorded" reminder every time Listen starts, not once a day.'
}
