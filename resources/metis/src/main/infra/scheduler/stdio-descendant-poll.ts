/** The one-shot timer behind the shared stdio descendant poll (infra/process/descendant-poller.ts). */
export function scheduleStdioDescendantTick(run: () => void, ms: number): () => void {
  const timer = setTimeout(run, ms)
  timer.unref?.()
  return () => clearTimeout(timer)
}
