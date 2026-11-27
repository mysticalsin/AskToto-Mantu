/**
 * Read-only on-device vocabulary for Parakeet and Whisper import.
 * Terms already stored on this machine: correction targets, dictation preferred spellings, and brain names.
 * No network, no disk writes, and no logs of the terms themselves.
 * Static imports keep these modules inside the bytecode bundle. A deferred lookup would fail
 * closed and every decode would see an empty vocabulary.
 */
import { normalizeAsrVocabulary, type AsrVocabularyProvider } from '@shared/asr-vocabulary'
import { requireAuth as readSignedIn } from './auth'
import { loadEntityDisplayNames } from './brain/store'
import { currentDictationMemory } from './features/dictation/dictation-memory-registry'
import { getSettings as readSettings } from './store'

export interface AsrVocabularySettings {
  asrEntityBias?: boolean
  asrCorrections?: ReadonlyArray<{ from?: string; to?: string; target?: string }>
}

export interface AsrVocabularySourceDeps {
  requireAuth: () => boolean
  getSettings: () => AsrVocabularySettings
  readBrainNames: () => readonly string[] | Promise<readonly string[]>
}

export const ON_DEVICE_ASR_VOCABULARY_ID = 'on-device-local'

function pushString(terms: string[], value: unknown): void {
  if (typeof value === 'string') terms.push(value)
}

/** Correction targets already in memory. No dictionary read and no brain scan. */
function correctionTerms(settings: AsrVocabularySettings): string[] {
  const terms: string[] = []
  for (const pair of settings.asrCorrections ?? []) {
    pushString(terms, pair?.to)
    if (typeof pair?.to !== 'string') pushString(terms, pair?.target)
  }
  return terms
}

/**
 * Terms a live decode can use without waiting. Signed-out sessions and a switched-off bias contribute nothing.
 * Dictation spellings and brain names stay out of this path: those reads are cached separately.
 */
export function collectSyncLocalAsrVocabulary(deps: AsrVocabularySourceDeps = defaultAsrVocabularyDeps()): string[] {
  try {
    if (deps.requireAuth() !== true) return []
    const settings = deps.getSettings()
    if (!settings || settings.asrEntityBias === false) return []
    return correctionTerms(settings)
  } catch {
    return []
  }
}

/** Preferred spellings from the installed dictation memory. Missing memory or a read error is empty. */
async function readInstalledDictationTerms(): Promise<string[]> {
  try {
    const memory = currentDictationMemory()
    if (!memory) return []
    const listed = await memory.dictionaryList()
    if (listed.status !== 'ok') return []
    const terms: string[] = []
    for (const entry of listed.entries) pushString(terms, entry.preferred)
    return terms
  } catch {
    return []
  }
}

/** Signed-out sessions and `asrEntityBias: false` contribute nothing. Failures become an empty list. */
export async function collectLocalAsrVocabulary(deps: AsrVocabularySourceDeps): Promise<string[]> {
  let signedIn = false
  try {
    signedIn = deps.requireAuth() === true
  } catch {
    return []
  }
  if (!signedIn) return []

  let settings: AsrVocabularySettings
  try {
    settings = deps.getSettings()
  } catch {
    return []
  }
  if (!settings || settings.asrEntityBias === false) return []

  const terms = correctionTerms(settings)
  try {
    for (const term of await readInstalledDictationTerms()) pushString(terms, term)
  } catch {
    /* a missing dictionary is not a transcription failure */
  }
  try {
    const names = await deps.readBrainNames()
    if (Array.isArray(names)) {
      for (const name of names) pushString(terms, name)
    }
  } catch {
    /* a missing brain is not a transcription failure */
  }
  return normalizeAsrVocabulary(terms)
}

/** Production getters. Each call is guarded so a store failure cannot fail a decode. */
export function defaultAsrVocabularyDeps(): AsrVocabularySourceDeps {
  return {
    requireAuth: () => {
      try {
        return readSignedIn() === true
      } catch {
        return false
      }
    },
    getSettings: () => {
      try {
        return readSettings()
      } catch {
        return { asrEntityBias: false, asrCorrections: [] }
      }
    },
    readBrainNames: async () => {
      try {
        const loaded = await loadEntityDisplayNames(readSettings())
        return Array.isArray(loaded?.names) ? loaded.names : []
      } catch {
        return []
      }
    }
  }
}

export function registerDefaultAsrVocabularySources(
  register: (id: string, provider: AsrVocabularyProvider) => () => void,
  deps?: AsrVocabularySourceDeps
): () => void {
  const resolved = deps ?? defaultAsrVocabularyDeps()
  return register(ON_DEVICE_ASR_VOCABULARY_ID, { getTerms: () => collectLocalAsrVocabulary(resolved) })
}
