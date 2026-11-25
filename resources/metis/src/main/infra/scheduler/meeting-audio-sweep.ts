/** The temporary meeting audio's hourly sweep (spools older than 24 hours go): the timer is unref'd so it never keeps the app alive. */
export function startMeetingAudioSweep(run: () => void, everyMs: number): () => void {
  const timer = setInterval(run, everyMs)
  timer.unref?.()
  return () => clearInterval(timer)
}
