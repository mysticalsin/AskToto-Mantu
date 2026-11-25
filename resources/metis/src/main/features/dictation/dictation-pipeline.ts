/**
 * The dictation text pipeline (G25): what happens between the recognizer's text and the insertion port. Pure.
 *
 * Order: silence and recognizer wrappers are dropped (nothing is inserted); the language is detected unless the
 * person pinned one; the text is cleaned by deterministic rules into the corrected revision. The raw recognizer
 * text is always revision 1 and the corrected text revision 2, side by side, and the corrected text is used only if
 * it passes `verifyNoInvention`, otherwise the raw text (markers removed, on one line) stands in its place.
 * Text, raw or corrected, is never logged here.
 */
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
   * A conservative, wording-preserving repair of the recognizer's text (vocabulary near misses, spoken numbers). It
   * runs on the spoken text before cleanup, so `verifyNoInvention` still compares the cleaned text with what was
   * said after the repair. Raw text (revision 1) is untouched. A throwing or empty repair is ignored.
   */
  refine?: (text: string) => string
}

export function runDictationPipeline(raw: string, options: DictationPipelineOptions = {}): DictationPipelineResult {
  if (isEmptyOrRecognizerSentinel(raw)) return { kind: 'dropped', reason: raw.trim() ? 'wrapper' : 'empty' }
  const stripped = stripRecognizerMarkers(raw)
  const spoken = refineSpoken(stripped, options.refine)
  const language = resolveLanguage(spoken, options.language)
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
