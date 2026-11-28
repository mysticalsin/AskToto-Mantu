/**
 * The languages Parakeet TDT v3 transcribes (its 25 European languages, display names as in lang-id.ts).
 * The model takes no language option: it decodes whichever of these is spoken, per window, so a mid-sentence
 * switch needs no state machine. Whisper is therefore only needed for a language outside this set.
 */
export const PARAKEET_LANGUAGES: ReadonlySet<string> = new Set([
  'Bulgarian', 'Croatian', 'Czech', 'Danish', 'Dutch', 'English', 'Estonian', 'Finnish', 'French', 'German',
  'Greek', 'Hungarian', 'Italian', 'Latvian', 'Lithuanian', 'Maltese', 'Polish', 'Portuguese', 'Romanian',
  'Russian', 'Slovak', 'Slovenian', 'Spanish', 'Swedish', 'Ukrainian'
])

/** The languages a meeting is expected to use. Parakeet covers each of them, and Settings keeps them visible. */
export const PARAKEET_MAIN_LANGUAGES = ['English', 'French', 'Spanish', 'Portuguese', 'Italian'] as const

const FOLDED = new Set([...PARAKEET_LANGUAGES].map((name) => name.toLowerCase()))

/** 'auto' (or empty) lets the model detect, so it is always covered; a named language must be in the set. */
export function parakeetCoversLanguage(language: string): boolean {
  const name = language.trim().toLowerCase()
  return name === '' || name === 'auto' || FOLDED.has(name)
}

/**
 * Live engine for a session: Parakeet stays Parakeet unless the user pinned a language it does not cover.
 * A deliberate Whisper, Apple or cloud choice is never overridden.
 */
/**
 * Languages to offer in Settings. Parakeet keeps the main meeting languages visible, plus any
 * language it does not cover, plus the saved choice.
 */
export function spokenLanguageChoices(engine: string, current: string, languages: readonly string[]): string[] {
  if (engine !== 'parakeet') return [...languages]
  const main = new Set<string>(PARAKEET_MAIN_LANGUAGES)
  return languages.filter((name) => name === current || main.has(name) || !parakeetCoversLanguage(name))
}

export function liveEngineForLanguage<E extends string>(engine: E, language: string): E | 'whisper' {
  return engine === 'parakeet' && !parakeetCoversLanguage(language) ? 'whisper' : engine
}
