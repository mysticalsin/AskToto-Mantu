/** Short poll for the Teams roster feed. The feature calls this; this file does not import a feature. */
export function startTeamsRosterPoll(tick: () => void, everyMs: number): () => void {
  const timer = setInterval(tick, everyMs)
  timer.unref?.()
  return () => clearInterval(timer)
}
