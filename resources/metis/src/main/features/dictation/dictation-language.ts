/**
 * The language of a dictated utterance, and the person's override (G25). Pure.
 *
 * Detection is by script first (kana means Japanese, Han alone means Chinese, Thai, Hangul) and then, for Latin
 * script, by a short stop-word score for English, French, Spanish and Portuguese. Anything else is `und`: cleanup
 * then applies its script rules only, which are language independent. A pinned language always wins over detection.
 */
import { hasKana } from './dictation-script'

export interface ResolvedLanguage {
  /** A lower-case primary language code (`en`, `fr`, `zh`), or `und` when nothing could be detected. */
  readonly code: string
  readonly source: 'detected' | 'override'
}

const STOP_WORDS: Record<'en' | 'fr' | 'es' | 'pt', ReadonlySet<string>> = {
  en: new Set("the and to of is are i you it that in for with this not don't will be have on we my can but".split(' ')),
  fr: new Set(
    "le la les de des du et est je tu il nous vous pas que qui un une pour dans ce ne en au sur avec n'a".split(' ')
  ),
  es: new Set('el la los las de del y es que no un una para con en yo usted estoy por se lo muy al'.split(' ')),
  pt: new Set('o a os as de do da e é que não nao um uma para com em eu você voce está estou por mais se'.split(' '))
}
const count = (text: string, re: RegExp): number => text.match(re)?.length ?? 0

export function detectLanguage(text: string): string {
  const han = count(text, /\p{Script=Han}/gu)
  const kana = count(text, /[\p{Script=Hiragana}\p{Script=Katakana}]/gu)
  const thai = count(text, /\p{Script=Thai}/gu)
  const hangul = count(text, /\p{Script=Hangul}/gu)
  const latin = count(text, /\p{Script=Latin}/gu)
  // A character of an unspaced script carries more than a Latin letter.
  const weights: Array<[string, number]> = [
    ['ja', hasKana(text) ? (kana + han) * 3 : 0],
    ['zh', hasKana(text) ? 0 : han * 3],
    ['th', thai * 3],
    ['ko', hangul * 3],
    ['latin', latin]
  ]
  weights.sort((a, b) => b[1] - a[1])
  const [best, weight] = weights[0] as [string, number]
  if (weight === 0) return 'und'
  if (best !== 'latin') return best

  const scores = { en: 0, fr: 0, es: 0, pt: 0 }
  for (const word of text.toLowerCase().match(/[\p{L}'’]+/gu) ?? []) {
    const w = word.replace(/’/g, "'")
    for (const code of ['en', 'fr', 'es', 'pt'] as const) if (STOP_WORDS[code].has(w)) scores[code] += 1
  }
  if (/[ãõ]/i.test(text)) scores.pt += 3
  if (/[ñ¿¡]/i.test(text)) scores.es += 3
  if (/[èùœëï]/i.test(text)) scores.fr += 2
  const ranked = (Object.entries(scores) as Array<[string, number]>).sort((a, b) => b[1] - a[1])
  const [top, second] = [ranked[0] as [string, number], ranked[1] as [string, number]]
  return top[1] >= 1 && top[1] > second[1] ? top[0] : 'und'
}

const LANGUAGE_TAG = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i

/** `auto` or a language tag; anything else (a malformed value) means detect. */
export function normalizeLanguageSetting(value: unknown): string {
  if (typeof value !== 'string') return 'auto'
  const trimmed = value.trim()
  return LANGUAGE_TAG.test(trimmed) ? trimmed.toLowerCase() : 'auto'
}

export function resolveLanguage(text: string, setting: unknown): ResolvedLanguage {
  const pinned = normalizeLanguageSetting(setting)
  if (pinned !== 'auto') return { code: pinned.split('-')[0] as string, source: 'override' }
  return { code: detectLanguage(text), source: 'detected' }
}
