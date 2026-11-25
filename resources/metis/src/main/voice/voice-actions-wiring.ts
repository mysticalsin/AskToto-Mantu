/**
 * The production wiring of the voice actions runtime: the same runtime, with dictation given what makes it standalone
 * (a window of its own to listen in, and the wording repair) unless the caller already chose its own. index.ts imports
 * the runtime through here; tests keep importing voice-actions-runtime.ts, which never opens a window.
 */
import { currentDictationMemory } from '../features/dictation'
import {
  createDictationRefiner,
  createDictationRescue,
  createStandaloneDictationCapture,
  shareCaptureHost
} from '../features/dictation-capture'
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
  // One window serves both: dictation and hold-to-talk share the host, so the microphone, the warm model and the
  // pre-roll are not duplicated. A caller that brought its own dictation host (a test) keeps it, and then voice listens
  // in the renderer as before unless it brought a voice host too.
  const own = deps.dictation?.capture ? null : createStandaloneDictationCapture(deps.platform)
  const shared = own ? shareCaptureHost(own) : null
  const capture = deps.dictation?.capture ?? shared?.dictation ?? undefined
  return createRuntime({
    ...deps,
    voice: { ...deps.voice, capture: deps.voice?.capture ?? shared?.voice },
    dictation: {
      ...deps.dictation,
      capture,
      refine: deps.dictation?.refine ?? createDictationRefiner(createDictionaryTerms()),
      rescue: deps.dictation?.rescue ?? createDictationRescue()
    }
  })
}
