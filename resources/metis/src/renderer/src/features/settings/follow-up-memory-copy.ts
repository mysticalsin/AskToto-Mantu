/** Follow-up memory. A meeting's context is named only when this computer can hear one. */
export function followUpMemoryDesc(noAudio: boolean): string {
  if (noAudio) return "On by default. Follow-ups can use this chat's recent answers for 10 minutes."
  return "On by default. Follow-ups can use this chat's recent answers for 10 minutes. During a live meeting, the meeting context is always kept."
}
