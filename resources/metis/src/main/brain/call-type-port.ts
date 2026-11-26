import { enqueueIngest, hasUsableProvider, updateIndex } from './ingest'
import type { CallTypeIngestPort } from './call-type-wiring'

/** The real ingest queue behind the call-type flows. Every member resolves the import at call time. */
export const liveCallTypePort: CallTypeIngestPort = {
  updateIndex: (s, mutate) => updateIndex(s, mutate),
  enqueueIngest: (file, opts) => enqueueIngest(file, opts),
  hasUsableProvider: (s) => hasUsableProvider(s)
}
