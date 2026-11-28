/** The recording reminder. With nothing to hear, Listen cannot start, so the reminder cannot show. */
export function consentReminderDesc(noAudio: boolean): string {
  if (noAudio) return 'No microphone or speaker was found, so the recording reminder cannot show.'
  return 'Show the "other participants are being recorded" reminder every time Listen starts, not once a day.'
}
