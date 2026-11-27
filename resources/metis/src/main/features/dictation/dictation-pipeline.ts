/**
 * The dictation text pipeline (G25): what happens between the recognizer's text and the insertion port. Pure.
 *
 * Order: silence and recognizer wrappers are dropped (nothing is inserted); a wording repair may run; the language
 * is detected unless the person pinned one. Spoken times and percentages follow the pin, unless that number was
 * spoken in another language. The text is cleaned by deterministic rules into the corrected revision. Raw text is
 * always revision 1 and the corrected text revision 2, side by side, and the corrected text is used only if it
 * passes `verifyNoInvention` against the text after the repair and the number writing, otherwise that text (on one
 * line) stands in its place.
 * Text, raw or corrected, is never logged here.
 */
import { formatSpokenNumbers } from '@shared/inverse-text-normalisation'
import { detectLanguage as detectUtterance } from '@shared/lang-id'
import { cleanupDictationText, collapseWhitespace, verifyNoInvention } from './dictation-cleanup'
import { isEmptyOrRecognizerSentinel, stripRecognizerMarkers } from './dictation-gate'
import { resolveLanguage, type ResolvedLanguage } from './dictation-language'
import { contentUnits, stripFillerUnits } from './dictation-script'

export interface DictationRevisions {
  /** The recognizer's text exactly as received. Never altered, never lost. */
  readonly raw: string
  /** The rule-corrected text: what is inserted. */
  readonly corrected: string
}

export type DictationPipelineResult =
  | { readonly kind: 'dropped'; readonly reason: 'empty' | 'wrapper' | 'silence' }
  | {
      readonly kind: 'text'
      readonly text: string
      readonly revisions: DictationRevisions
      readonly language: ResolvedLanguage
    }

export interface DictationPipelineOptions {
  language?: string
  /**
   * A conservative, wording-preserving repair of the recognizer's text (vocabulary). It runs on the spoken text
   * before numbers are written and before cleanup. Raw text (revision 1) is untouched. A throwing or empty repair
   * is ignored.
   */
  refine?: (text: string) => string
}

/** Names `formatSpokenNumbers` understands. Any other pinned code is passed through so it is left unwritten. */
const SPOKEN_NUMBER_LANGUAGE: Readonly<Record<string, string>> = {
  en: 'English',
  fr: 'French',
  es: 'Spanish',
  pt: 'Portuguese'
}

const HOUR_WORD = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve'
const MINUTE_WORD = 'oh|o|fifteen|twenty|thirty|forty|fifty'
const NUMBER_CUES: ReadonlyArray<readonly [string, RegExp]> = [
  ['French', /\bheures?\b|\bpour\s+cent\b|\bet\s+demie?\b|\bet\s+quart\b/iu],
  ['Portuguese', /\bpor\s+cento\b|\be\s+meia\b/iu],
  ['Spanish', /\bpor\s+ciento\b|\by\s+media\b|\by\s+cuarto\b/iu],
  [
    'English',
    new RegExp(
      `\\b(?:${HOUR_WORD})\\s+(?:${MINUTE_WORD})\\b|\\bpercent\\b|\\bhalf\\s+past\\b|` +
        "\\bquarter\\s+(?:past|to)\\b|\\bo['’]clock\\b",
      'iu'
    )
  ]
]

const ITN_LANGUAGES = new Set(['English', 'French', 'Portuguese', 'Spanish'])

/** A clock already written with `h` (`10h30`, `10 h 30`): French and Portuguese. */
const H_CLOCK = /(?<![\d:])\d{1,2}\s?h\s?:?\s*[0-5]\d(?![\d:])/iu
/** A clock already written with a colon (`10:30`): English and Spanish. */
const COLON_CLOCK = /(?<![\d:])\d{1,2}\s*:\s*[0-5]\d(?![\d:])/iu

/** True when the pin would recast a clock that is already in the other family's form. */
function digitFormConflicts(pinned: string, text: string): boolean {
  if (pinned === 'English' || pinned === 'Spanish') return H_CLOCK.test(text)
  return COLON_CLOCK.test(text)
}

function detectedItnLanguage(text: string): string | null {
  const lang = detectUtterance(text).lang
  return lang && ITN_LANGUAGES.has(lang) ? lang : null
}

/** The language the number was spoken in, when that is clear. A tie or a short line returns null. */
function languageOfSpokenNumber(text: string): string | null {
  let cue: string | null = null
  for (const [lang, re] of NUMBER_CUES) {
    if (!re.test(text)) continue
    if (cue) return detectedItnLanguage(text)
    cue = lang
  }
  return cue ?? detectedItnLanguage(text)
}

function spokenNumberLanguage(code: string, text: string): string | undefined {
  if (code === 'und') return undefined
  const pinned = SPOKEN_NUMBER_LANGUAGE[code]
  // A pin we cannot write (`de` and the rest) stays unwritten. Do not fall back to another language.
  if (!pinned) return code
  const heard = languageOfSpokenNumber(text)
  if (heard && heard !== pinned) return heard
  // No language evidence: leave a clock that is already written in the other family's form.
  if (!heard && digitFormConflicts(pinned, text)) return undefined
  return pinned
}

export function runDictationPipeline(raw: string, options: DictationPipelineOptions = {}): DictationPipelineResult {
  if (isEmptyOrRecognizerSentinel(raw)) return { kind: 'dropped', reason: raw.trim() ? 'wrapper' : 'empty' }
  const stripped = stripRecognizerMarkers(raw)
  const repaired = refineSpoken(stripped, options.refine)
  const language = resolveLanguage(repaired, options.language)
  const spoken = formatSpokenNumbers(repaired, spokenNumberLanguage(language.code, repaired))
  const cleaned = cleanupDictationText(spoken, language.code)
  const corrected = verifyNoInvention(spoken, cleaned) ? cleaned : collapseWhitespace(spoken)
  // Nothing left but punctuation or fillers: a silent or near-empty capture inserts nothing.
  if (stripFillerUnits(contentUnits(corrected)).length === 0) return { kind: 'dropped', reason: 'silence' }
  return { kind: 'text', text: corrected, revisions: { raw, corrected }, language }
}

function refineSpoken(text: string, refine: ((text: string) => string) | undefined): string {
  if (!refine) return text
  try {
    const refined = refine(text)
    return typeof refined === 'string' && refined.trim().length > 0 ? refined : text
  } catch {
    return text
  }
}
