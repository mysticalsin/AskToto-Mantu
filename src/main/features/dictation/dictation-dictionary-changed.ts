/**
 * Dictionary-changed signal. Sent after the dictionary write has released its lock, so a listener
 * may read the saved list. The dictation cache uses it to refresh. Key-down still does not read.
 */

export interface LearnedCorrection {
  readonly heard: string
  readonly written: string
  readonly undoId?: string | null
}

const listeners = new Set<() => void>()
const correctionListeners = new Set<(pair: LearnedCorrection) => void>()

export function onDictionaryChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function onCorrectionLearned(listener: (pair: LearnedCorrection) => void): () => void {
  correctionListeners.add(listener)
  return () => {
    correctionListeners.delete(listener)
  }
}

export function emitDictionaryChanged(): void {
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      // One listener cannot block the caller or the other listeners.
    }
  }
}

export function emitCorrectionLearned(pair: LearnedCorrection): void {
  for (const listener of [...correctionListeners]) {
    try {
      listener(pair)
    } catch {
      // One listener cannot block the caller or the other listeners.
    }
  }
}

/** Drops listeners left by a test. Production never calls this. */
export function resetDictionaryChangedForTest(): void {
  listeners.clear()
  correctionListeners.clear()
}
