/**
 * Main-process registry for read-only ASR vocabulary providers.
 *
 * Any feature that owns domain terms (brain entities, user corrections, personal dictation dictionary)
 * registers a read-only `AsrVocabularyProvider` here; `parakeetTranscribe` and `whisperImportTranscribe`
 * resolve the merged, bounded vocabulary automatically on every decode without coupling the ASR engines
 * to any specific store or UI.
 */
import { MAX_ASR_VOCABULARY_TERMS, normalizeAsrVocabulary, type AsrVocabularyProvider } from '@shared/asr-vocabulary'
import {
  collectSyncLocalAsrVocabulary,
  ON_DEVICE_ASR_VOCABULARY_ID,
  registerDefaultAsrVocabularySources
} from './asr-vocabulary-sources'

const providers = new Map<string, AsrVocabularyProvider>()
let defaultInstalled = false
/** How long a live decode may reuse the last provider read before asking for a refresh. */
const VOCABULARY_REFRESH_MS = 15_000
let generation = 0
let snapshot: string[] | null = null
let snapshotAt = 0
let inflight: Promise<void> | null = null

function invalidateVocabularyCache(): void {
  generation += 1
  snapshot = null
  snapshotAt = 0
}

/** Registers a named read-only vocabulary provider and returns an unregister function. */
export function registerAsrVocabularyProvider(id: string, provider: AsrVocabularyProvider): () => void {
  providers.set(id, provider)
  invalidateVocabularyCache()
  return () => {
    if (providers.get(id) === provider) {
      providers.delete(id)
      invalidateVocabularyCache()
    }
  }
}

/** Removes a registered provider by id. */
export function unregisterAsrVocabularyProvider(id: string): void {
  if (!providers.delete(id)) return
  invalidateVocabularyCache()
}

/** Clears all registered providers (intended for tests and session resets). */
export function clearAsrVocabularyProviders(): void {
  providers.clear()
  defaultInstalled = false
  invalidateVocabularyCache()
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
 * Reads every provider. A failing provider is isolated so transcription never fails because of a store error.
 * This is the disk-backed read: brain names and the dictation dictionary live here.
 */
async function readProviderTerms(): Promise<string[]> {
  ensureDefaultAsrVocabularyProvider()
  if (providers.size === 0) return []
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
  return normalizeAsrVocabulary(collected)
}

function remember(terms: string[], gen: number): void {
  if (generation !== gen) return
  snapshot = terms
  snapshotAt = Date.now()
}

/** Refresh the cached provider terms. One read at a time; a newer registry wins. */
export function refreshAsrVocabulary(): Promise<void> {
  if (inflight) return inflight
  const gen = generation
  inflight = (async () => {
    try {
      remember(await readProviderTerms(), gen)
    } finally {
      inflight = null
    }
  })()
  return inflight
}

function withExtras(base: readonly string[], extraTerms: readonly string[] | undefined, maxTerms: number): string[] {
  if (!extraTerms || extraTerms.length === 0) return base.slice(0, maxTerms)
  return normalizeAsrVocabulary([...base, ...extraTerms], maxTerms)
}

/**
 * Vocabulary for a live caption. In-memory corrections are included immediately. Brain names and
 * dictation spellings come from the last refresh, and a missing or old cache refreshes in the background.
 * This function never waits on a provider.
 */
export function liveAsrVocabulary(
  extraTerms?: readonly string[],
  maxTerms: number = MAX_ASR_VOCABULARY_TERMS
): string[] {
  ensureDefaultAsrVocabularyProvider()
  const stale = snapshot === null || Date.now() - snapshotAt >= VOCABULARY_REFRESH_MS
  if (stale) void refreshAsrVocabulary()
  return withExtras(
    normalizeAsrVocabulary([...collectSyncLocalAsrVocabulary(), ...(snapshot ?? [])], maxTerms),
    extraTerms,
    maxTerms
  )
}

/**
 * Resolves the deduplicated, bounded vocabulary from all registered providers plus any per-call terms.
 * A failing provider is isolated so transcription never fails because of a store error.
 * Import and tests wait for this. A live caption uses `liveAsrVocabulary` instead.
 */
export async function resolveAsrVocabulary(
  extraTerms?: readonly string[],
  maxTerms: number = MAX_ASR_VOCABULARY_TERMS
): Promise<string[]> {
  ensureDefaultAsrVocabularyProvider()
  if (providers.size === 0 && (!extraTerms || extraTerms.length === 0)) return []
  const gen = generation
  const terms = await readProviderTerms()
  remember(terms, gen)
  return withExtras(terms, extraTerms, maxTerms)
}

export type { AsrVocabularyProvider }
