/**
 * Where the content-free retention-filter events go (plan D8, S4 admin reporting). The brain emits a closed-vocabulary
 * event (src/shared/brain-filter-event.ts: counts per category, or a skip reason); whoever installs the sink decides
 * what to do with it. In the app the sink is the Operator ingest path; with no sink, or a sink that throws, nothing
 * happens: reporting must never affect what the brain stores.
 */
import type { BrainFilterEvent } from '@shared/brain-filter-event'

type Sink = (event: BrainFilterEvent) => void | Promise<void>
let sink: Sink | null = null

export function setBrainFilterSink(next: Sink | null): void {
  sink = next
}

export function emitBrainFilterEvent(event: BrainFilterEvent): void {
  if (!sink) return
  try {
    void Promise.resolve(sink(event)).catch(() => undefined)
  } catch {
    /* reporting is best effort */
  }
}
