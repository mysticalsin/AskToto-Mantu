/**
 * Main-process registry for read-only ASR vocabulary providers.
 *
 * Any feature that owns domain terms (brain entities, user corrections, personal dictation dictionary)
 * registers a read-only `AsrVocabularyProvider` here; `parakeetTranscribe` and `whisperImportTranscribe`
 * resolve the merged, bounded vocabulary automatically on every decode without coupling the ASR engines
 * to any specific store or UI.
 */
import { MAX_ASR_VOCABULARY_TERMS, normalizeAsrVocabulary, type AsrVocabularyProvider } from '@shared/asr-vocabulary'
import { ON_DEVICE_ASR_VOCABULARY_ID, registerDefaultAsrVocabularySources } from './asr-vocabulary-sources'

const providers = new Map<string, AsrVocabularyProvider>()
let defaultInstalled = false

/** Registers a named read-only vocabulary provider and returns an unregister function. */
export function registerAsrVocabularyProvider(id: string, provider: AsrVocabularyProvider): () => void {
  providers.set(id, provider)
  return () => {
    if (providers.get(id) === provider) providers.delete(id)
  }
}

/** Removes a registered provider by id. */
export function unregisterAsrVocabularyProvider(id: string): void {
  providers.delete(id)
}

/** Clears all registered providers (intended for tests and session resets). */
export function clearAsrVocabularyProviders(): void {
  providers.clear()
  defaultInstalled = false
}

/**
 * Installs the on-device source once. Another registered provider does not suppress it.
 * A caller that already registered `ON_DEVICE_ASR_VOCABULARY_ID` keeps that provider.
 */
export function ensureDefaultAsrVocabularyProvider(): void {
  if (defaultInstalled) return
  defaultInstalled = true
  if (providers.has(ON_DEVICE_ASR_VOCABULARY_ID)) return
  registerDefaultAsrVocabularySources(registerAsrVocabularyProvider)
}

/**
 * Resolves the deduplicated, bounded vocabulary from all registered providers plus any per-call terms.
 * A failing provider is isolated so transcription never fails because of a store error.
 */
export async function resolveAsrVocabulary(
  extraTerms?: readonly string[],
  maxTerms: number = MAX_ASR_VOCABULARY_TERMS
): Promise<string[]> {
  ensureDefaultAsrVocabularyProvider()
  if (providers.size === 0 && (!extraTerms || extraTerms.length === 0)) return []
  const collected: string[] = []
  for (const provider of providers.values()) {
    try {
      const terms = await provider.getTerms()
      if (Array.isArray(terms)) {
        for (const term of terms) collected.push(term)
      }
    } catch {
      /* a broken vocabulary provider must never interrupt transcription */
    }
  }
  if (extraTerms) {
    for (const term of extraTerms) collected.push(term)
  }
  return normalizeAsrVocabulary(collected, maxTerms)
}

export type { AsrVocabularyProvider }
