/**
 * The production wiring of the voice actions runtime: the same runtime, with dictation given what makes it standalone
 * (a window of its own to listen in, and the wording repair) unless the caller already chose its own. index.ts imports
 * the runtime through here; tests keep importing voice-actions-runtime.ts, which never opens a window.
 */
import { currentDictationMemory, onDictionaryChanged } from '../features/dictation'
import {
  createDictationRefiner,
  createDictationRescue,
  createStandaloneDictationCapture,
  shareCaptureHost,
  standaloneTurnUsesParakeet
} from '../features/dictation-capture'
import { createDictationTermCache } from '../features/dictation-capture/dictation-term-cache'
import type { DictationVocabularyEntry } from '../features/dictation-capture/term-source'
import { readOverlayChrome } from '../features/overlay-state/overlay-state'
import {
  createVoiceActionsRuntime as createRuntime,
  type VoiceActionsRuntime,
  type VoiceActionsRuntimeDeps
} from './voice-actions-runtime'

export { createCommandMicAvailability } from './voice-actions-runtime'

/** The dictionary as it is now: heard form and preferred spelling. Empty when there is no memory or the read fails. */
function loadDictionary(): Promise<readonly DictationVocabularyEntry[]> {
  const memory = currentDictationMemory()
  if (!memory) return Promise.resolve([])
  return memory
    .dictionaryList()
    .then((list) =>
      list.status === 'ok' ? list.entries.map((entry) => ({ heard: entry.heard, preferred: entry.preferred })) : []
    )
}

export function createVoiceActionsRuntime(deps: VoiceActionsRuntimeDeps): VoiceActionsRuntime {
  // One window serves both: dictation and hold-to-talk share the host, so the microphone, the warm model and the
  // pre-roll are not duplicated. A caller that brought its own dictation host (a test) keeps it, and then voice listens
  // in the renderer as before unless it brought a voice host too.
  const dictionary = createDictationTermCache(loadDictionary, onDictionaryChanged)
  const own = deps.dictation?.capture ? null : createStandaloneDictationCapture(deps.platform)
  const shared = own ? shareCaptureHost(own) : null
  const capture = deps.dictation?.capture ?? shared?.dictation ?? undefined
  // That window's turns are decoded by the chosen model, and the speech process holds one model at a time: loading
  // Parakeet for a turn it does not do would push the chosen one out, at every press of the key.
  const ensure = async (): Promise<void> => {
    if (await standaloneTurnUsesParakeet()) await deps.parakeet.ensure()
  }
  return createRuntime({
    ...deps,
    parakeet: own ? { ...deps.parakeet, ensure } : deps.parakeet,
    windowShown:
      deps.windowShown ??
      (() => {
        const win = deps.window?.()
        if (!win || win.isDestroyed() || !win.isVisible()) return false
        const chrome = readOverlayChrome()
        return !chrome.islandResting && !chrome.minimized && !chrome.settingsSurfaceOpen
      }),
    voice: { ...deps.voice, capture: deps.voice?.capture ?? shared?.voice },
    dictation: {
      ...deps.dictation,
      capture,
      refine: deps.dictation?.refine ?? createDictationRefiner(() => dictionary.terms()),
      rescue: deps.dictation?.rescue ?? createDictationRescue(),
      warmDictionary: () => {
        void dictionary.warm()
      }
    }
  })
}
