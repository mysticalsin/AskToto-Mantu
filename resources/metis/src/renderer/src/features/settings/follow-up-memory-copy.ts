/** Saved chats. The sentence follows the switch, so an off switch does not say the chat is being saved. */
export function keepChatsDesc(on: boolean): string {
  if (!on) return 'This chat is not saved on this computer.'
  return 'This chat is saved on this computer and comes back after a restart.'
}

/** Follow-up memory. A meeting's context is named only when this computer can hear one. */
export function followUpMemoryDesc(noAudio: boolean | null): string {
  if (noAudio == null) return 'Checking whether a microphone or speaker is connected.'
  if (noAudio) {
    return "On by default. Follow-ups can use this chat's recent answers for 10 minutes, once an answer exists."
  }
  return "On by default. Follow-ups can use this chat's recent answers for 10 minutes. During a live meeting, the meeting context is always kept."
}
