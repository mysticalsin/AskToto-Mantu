/**
 * The dictation dictionary, read at the moment a line is repaired. A word the person just added is visible to the
 * next dictation. A failed read is an empty list, and the following read is allowed to try again. In-flight reads
 * share one promise so two repairs in the same turn do not open the dictionary twice.
 */
export interface DictationVocabularyEntry {
  readonly heard: string
  readonly preferred: string
}

/** A dictionary read that takes longer than this is treated as empty, so a stuck read cannot hold the HUD. */
export const DICTIONARY_READ_MS = 1_500

export function createFreshTermSource(
  load: () => Promise<readonly DictationVocabularyEntry[]>
): () => Promise<readonly DictationVocabularyEntry[]> {
  let pending: Promise<readonly DictationVocabularyEntry[]> | null = null
  return () => {
    if (pending) return pending
    let timer: ReturnType<typeof setTimeout> | undefined
    const run = new Promise<readonly DictationVocabularyEntry[]>((resolve) => {
      let done = false
      const finish = (list: readonly DictationVocabularyEntry[]): void => {
        if (done) return
        done = true
        if (timer !== undefined) clearTimeout(timer)
        resolve(list)
      }
      timer = setTimeout(() => finish([]), DICTIONARY_READ_MS)
      Promise.resolve()
        .then(load)
        .then(
          (list) => finish(list),
          () => finish([])
        )
    })
    pending = run
    void run.finally(() => {
      if (pending === run) pending = null
    })
    return run
  }
}
