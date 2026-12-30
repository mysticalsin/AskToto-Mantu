import { tinyAsrCandidates } from './tinyasr-packs'

/**
 * The languages Parakeet TDT v3 transcribes (its 25 European languages, display names as in lang-id.ts).
 * The model takes no language option: it decodes whichever of these is spoken, per window, so a mid-sentence
 * switch needs no state machine. Whisper is therefore only needed for a language outside this set.
 */
export const PARAKEET_LANGUAGES: ReadonlySet<string> = new Set([
  'Bulgarian',
  'Croatian',
  'Czech',
  'Danish',
  'Dutch',
  'English',
  'Estonian',
  'Finnish',
  'French',
  'German',
  'Greek',
  'Hungarian',
  'Italian',
  'Latvian',
  'Lithuanian',
  'Maltese',
  'Polish',
  'Portuguese',
  'Romanian',
  'Russian',
  'Slovak',
  'Slovenian',
  'Spanish',
  'Swedish',
  'Ukrainian'
])

const FOLDED = new Set([...PARAKEET_LANGUAGES].map((name) => name.toLowerCase()))

/** 'auto' (or empty) lets the model detect, so it is always covered; a named language must be in the set. */
export function parakeetCoversLanguage(language: string): boolean {
  const name = language.trim().toLowerCase()
  return name === '' || name === 'auto' || FOLDED.has(name)
}

/**
 * Live engine for a session: Parakeet stays Parakeet unless the user pinned a language it does not cover.
 * TinyASR likewise leaves a language it has no model for to Whisper.
 * A deliberate Whisper, Apple or cloud choice is never overridden.
 */
export function liveEngineForLanguage<E extends string>(engine: E, language: string): E | 'whisper' {
  if (engine === 'parakeet' && !parakeetCoversLanguage(language)) return 'whisper'
  return engine === 'tinyasr' && tinyAsrCandidates(language, '').length === 0 ? 'whisper' : engine
}
