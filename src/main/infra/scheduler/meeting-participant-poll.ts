/** One owned poll for the meeting-participant status refresh (CAP-41); teardown stops it. */
export function startMeetingParticipantPoll(tick: () => void, intervalMs: number): () => void {
  const timer = setInterval(tick, intervalMs)
  timer.unref()
  return () => clearInterval(timer)
}
