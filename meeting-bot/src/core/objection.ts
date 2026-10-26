// Section 5.5: multilingual objection detection. Recall beats precision: a false positive only costs the notes.
// Matching is case-folded, accent-stripped and whole-phrase on word tokens, so "unrecording" or "stopped
// recording" never match but "Please STOP recording!" does.

export type ObjectionLang = 'en' | 'fr' | 'pt' | 'es' | 'de'

export const OBJECTION_PHRASES: Record<ObjectionLang, readonly string[]> = {
  en: [
    'stop recording',
    'stop the recording',
    "don't record",
    'do not record',
    'stop metis',
    'remove metis',
    'stop taking notes'
  ],
  fr: [
    "arrête l'enregistrement",
    "arrete l'enregistrement",
    "n'enregistre pas",
    "n'enregistrez pas",
    "arrêtez l'enregistrement"
  ],
  pt: ['pare de gravar', 'para de gravar', 'não grave', 'nao grave', 'parem a gravação'],
  es: ['deja de grabar', 'dejen de grabar', 'no grabes', 'no graben', 'detén la grabación'],
  de: ['aufnahme stoppen', 'nicht aufnehmen', 'aufnahme beenden', 'hör auf aufzunehmen']
}

export function foldText(input: string): string {
  return input
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
}

/** Word tokens after folding. Apostrophes (straight or curly) and punctuation separate tokens. */
export function tokenize(input: string): string[] {
  return foldText(input)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
}

const COMPILED: { lang: ObjectionLang; tokens: string[] }[] = []
for (const lang of Object.keys(OBJECTION_PHRASES) as ObjectionLang[]) {
  const seen = new Set<string>()
  for (const phrase of OBJECTION_PHRASES[lang]) {
    const tokens = tokenize(phrase)
    const key = tokens.join(' ')
    if (seen.has(key)) continue
    seen.add(key)
    COMPILED.push({ lang, tokens })
  }
}

function containsRun(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer
    }
    return true
  }
  return false
}

export interface ObjectionMatch {
  lang: ObjectionLang
}

/** Returns the language of the first matching phrase, or null. The matched text is never returned. */
export function detectObjection(text: string): ObjectionMatch | null {
  const tokens = tokenize(text)
  if (tokens.length === 0) return null
  for (const c of COMPILED) {
    if (containsRun(tokens, c.tokens)) return { lang: c.lang }
  }
  return null
}
