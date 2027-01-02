/**
 * speaker-id-cache.ts: lets an erasure drop every in-memory copy of the decrypted voiceprint list.
 * Without it, the next enrollment re-saves the cached profiles and resurrects erased biometric data.
 * Kept separate from speaker-id.ts so the erasers need not import the extractor and Electron code.
 */
/** One store per account: a voice kept under one is never matched or rewritten under another. */
export { localMark as voiceprintMark } from './memory-partition/item-owner'

const resets = new Set<() => void>()

/** Called by each SpeakerId instance; returns an unregister function. */
export function registerVoiceprintCache(reset: () => void): () => void {
  resets.add(reset)
  return () => {
    resets.delete(reset)
  }
}

/** Forget the cached voiceprint list of every SpeakerId so the next read comes from disk. Never throws. */
export function resetVoiceprintCaches(): void {
  for (const reset of [...resets]) {
    try {
      reset()
    } catch {
      /* a cache that cannot reset must not stop the erasure */
    }
  }
}
