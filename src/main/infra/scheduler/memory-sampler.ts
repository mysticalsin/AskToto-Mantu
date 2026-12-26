import { refreshVmStatReading } from '../../llm/available-memory'

/** Idle cadence for background vm_stat refreshes on macOS. Active callers still trigger an on-demand
 *  refresh in availableMemoryBytes() once READING_TTL_MS (10 s) elapses. */
export const MEMORY_SAMPLER_IDLE_MS = 60_000

/** Boot: take the first vm_stat reading now and refresh at the idle cadence on darwin so idle CPU avoids
 *  high-frequency subprocess forks. Elsewhere the gate reads freemem(). Returns a stop handle. */
export function startAvailableMemorySampler(
  platform: NodeJS.Platform = process.platform,
  intervalMs: number = MEMORY_SAMPLER_IDLE_MS
): () => void {
  if (platform !== 'darwin') return () => {}
  void refreshVmStatReading()
  const timer = setInterval(() => void refreshVmStatReading(), intervalMs)
  timer.unref()
  return () => clearInterval(timer)
}
