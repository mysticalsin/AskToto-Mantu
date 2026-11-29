/** A repeating timer the caller stops. Stays referenced so the work is not dropped while the app is open. */
export function startRepeatingTimer(run: () => void, everyMs: number): () => void {
  const timer = setInterval(run, everyMs)
  return () => clearInterval(timer)
}
