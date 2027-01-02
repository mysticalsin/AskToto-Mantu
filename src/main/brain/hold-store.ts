import { AsyncLocalStorage } from 'node:async_hooks'
import { currentPartitionId, pinnedMemoryOpen, runInPartition } from '../memory-partition/memory-access'

/**
 * Take this before an await that stands between a read and a write. Afterwards it says whether the same owner's store
 * is still there: false after an account switch or a purge, so nothing read before is written into what replaced it.
 */
export function holdStore(): () => boolean {
  const partitionId = currentPartitionId()
  const pinned = partitionId ? runInPartition(partitionId, () => AsyncLocalStorage.snapshot()) : null
  return () => !pinned || pinned(pinnedMemoryOpen)
}
