/**
 * The production wiring of the voice actions runtime: the same runtime, with dictation given what makes it standalone
 * (a window of its own to listen in, and the wording repair) unless the caller already chose its own. index.ts imports
 * the runtime through here; tests keep importing voice-actions-runtime.ts, which never opens a window.
 */
import { currentDictationMemory } from '../features/dictation'
import { createDictationRefiner, createDictationRescue, createStandaloneDictationCapture } from '../features/dictation-capture'
import { createVoiceActionsRuntime as createRuntime, type VoiceActionsRuntime, type VoiceActionsRuntimeDeps } from './voice-actions-runtime'

export { createCommandMicAvailability } from './voice-actions-runtime'

const TERM_REFRESH_MS = 30_000

/** The person's preferred spellings from the dictation dictionary, read in the background at most twice a minute. */
function createDictionaryTerms(now: () => number = Date.now): () => readonly string[] {
  let terms: string[] = []
  let readAt = Number.NEGATIVE_INFINITY
  return () => {
    if (now() - readAt >= TERM_REFRESH_MS) {
      readAt = now()
      void currentDictationMemory()
        ?.dictionaryList()
        .then((list) => {
          terms = list.status === 'ok' ? list.entries.map((entry) => entry.preferred) : []
        })
        .catch(() => undefined)
    }
    return terms
  }
}

export function createVoiceActionsRuntime(deps: VoiceActionsRuntimeDeps): VoiceActionsRuntime {
  const capture = deps.dictation?.capture ?? createStandaloneDictationCapture(deps.platform) ?? undefined
  return createRuntime({
    ...deps,
    dictation: {
      ...deps.dictation,
      capture,
      refine: deps.dictation?.refine ?? createDictationRefiner(createDictionaryTerms()),
      rescue: deps.dictation?.rescue ?? createDictationRescue()
    }
  })
}
