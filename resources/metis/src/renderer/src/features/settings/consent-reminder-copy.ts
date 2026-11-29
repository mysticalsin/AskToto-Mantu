/** The saved acknowledgement. With nothing to hear, it does not say a recording is happening. */
export function recordingAcknowledgement(noAudio: boolean | null): string {
  if (noAudio == null) return 'Checking whether a microphone or speaker is connected.'
  if (noAudio) return 'No microphone or speaker was found, so there is no recording to acknowledge.'
  return 'Your acknowledgement that you follow company policy and the law when recording.'
}

/** The consent section. With nothing to hear, it does not describe a reminder that is being shown. */
export function recordingConsentSectionDesc(noAudio: boolean | null): string {
  if (noAudio == null) return 'Checking whether a microphone or speaker is connected.'
  if (noAudio) return 'No microphone or speaker was found, so there is no consent reminder to show.'
  return 'This reminder is for you. It does not notify other participants, and getting their consent is on you.'
}

/** The recording reminder. With nothing to hear, Listen cannot start, so the reminder cannot show. */
export function consentReminderDesc(noAudio: boolean | null): string {
  if (noAudio == null) return 'Checking whether a microphone or speaker is connected.'
  if (noAudio) return 'No microphone or speaker was found, so the recording reminder cannot show.'
  return 'Show the "other participants are being recorded" reminder every time Listen starts, not once a day.'
}
