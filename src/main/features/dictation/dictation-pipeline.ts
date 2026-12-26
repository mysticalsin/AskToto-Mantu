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
import type {
  CustomSpokenRule,
  DictationPolishLevels,
  SmartLinkRule,
  VoiceSnippetRule
} from '@shared/dictation-options'
import { repairCollapsedRuns, repairFragmentedWords, repairSeamCasing } from './asr-seam-repair'
import { cleanupDictationText, collapseWhitespace, verifyNoInvention } from './dictation-cleanup'
import { isEmptyOrRecognizerSentinel, stripRecognizerMarkers } from './dictation-gate'
import { resolveLanguage, type ResolvedLanguage } from './dictation-language'
import { contentUnits, stripFillerUnits } from './dictation-script'
import { applyLearnedCasing, repairScreenNameSpelling } from './entity-spelling'
import { applyNumberAndCurrencyStyling } from './number-styling'
import { applyPauseSegmentation, type WordTiming } from './pause-segmenter'
import {
  FINISHING_BUDGET_MS,
  guardWordBoundaries,
  raceFinishingBudget,
  stripAssistantPreamble,
  type FinishingBudgetMode
} from './quality-guard'
import { applyQuestionInference } from './question-inference'
import { applySelfCorrections } from './self-correction'
import { expandSmartLinksAndSnippets } from './smart-links'
import { applySmartAutoLists } from './smart-lists'
import { applySmartInsertionSpacing, type SurroundingContext } from './smart-spacing'
import { applySpokenCommands } from './spoken-commands'
import { applySurfacePolish, resolvePolishLevel, type AppSurface } from './surface-polish'
import { boostDomainVocabulary } from './vocab-boost'

export { FINISHING_BUDGET_MS, raceFinishingBudget, type FinishingBudgetMode }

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
  /** R12: Active application writing surface (`code`, `terminal`, `chat`, `email`, `docs`, `default`). */
  surface?: AppSurface
  /** R12: Per-surface polish level overrides (`verbatim`, `clean`, `polished`). */
  polishLevels?: Partial<DictationPolishLevels>
  /** R12: Optional email sign-off appended on `email` surface when polish level is `polished`. */
  emailSignOff?: string
  /** R14: Spoken trigger phrases that expand into Markdown links. */
  smartLinks?: readonly SmartLinkRule[]
  /** R14: Spoken trigger phrases that expand into reusable text snippets. */
  voiceSnippets?: readonly VoiceSnippetRule[]
  /** R11: Surrounding caret characters (`before`, `after`) for smart insertion spacing & case repair. */
  surrounding?: SurroundingContext
  /** R11: Toggle smart insertion spacing when `surrounding` is provided (defaults to true). */
  smartSpacing?: boolean
  /** V1: Convert spoken structural commands (`new paragraph`, `new line`, `bullet point`). Opt-in (default: false). */
  spokenCommands?: boolean
  /** V2: Apply spoken self-corrections, stutters, and phrase retractions. Opt-in (default: false). */
  selfCorrections?: boolean
  /** V3: Infer question marks on high-precision interrogative utterances. Opt-in (default: false). */
  questionInference?: boolean
  /** V4: Merge numeric fragments, style currencies, and recompose phone numbers. Opt-in (default: false). */
  numberStyling?: boolean
  /** V5: Visible on-screen person names for phonetic spelling alignment. Active when non-empty. */
  visibleNames?: readonly string[]
  /** V5: Learned term casing list (`iOS`, `ExCom`, `GraphQL`, `Mantu`, `Métis`). Active when non-empty. */
  learnedCasing?: readonly string[]
  /** C3: Optional recognizer word timings for pause-driven paragraph segmentation. */
  wordTimings?: readonly WordTiming[]
  /** C4: Repair collapsed SentencePiece runs, fragmented subwords, and decode-window seam casing. Opt-in (default: false). */
  seamRepair?: boolean
  /** C6: Format spoken ordinal and numbered lists into numbered lines. Opt-in (default: false). */
  autoLists?: boolean
  /** User-defined spoken-to-written rules applied safely on word boundaries. */
  customSpokenRules?: readonly CustomSpokenRule[]
  /** Domain dictionary terms for split-token and near-homophone ASR repair. */
  vocabularyTerms?: readonly string[]
  /** Brain entity names for domain vocabulary boosting. */
  brainEntities?: readonly string[]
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

let pendingRuntimeKnownTerms: readonly string[] = []

/** Registers canonical domain terms applied during runtime refine so boundary guards permit them. */
export function registerPendingKnownTerms(terms: readonly string[]): void {
  pendingRuntimeKnownTerms = terms
}

export function runDictationPipeline(raw: string, options: DictationPipelineOptions = {}): DictationPipelineResult {
  const runtimeTerms = pendingRuntimeKnownTerms
  pendingRuntimeKnownTerms = []
  if (isEmptyOrRecognizerSentinel(raw)) return { kind: 'dropped', reason: raw.trim() ? 'wrapper' : 'empty' }
  const knownTerms = collectKnownTerms(options, runtimeTerms)
  const stripped = stripRecognizerMarkers(raw)
  const repaired = refineSpoken(stripped, options.refine, knownTerms)
  const boosted =
    (options.vocabularyTerms && options.vocabularyTerms.length > 0) ||
    (options.brainEntities && options.brainEntities.length > 0)
      ? boostDomainVocabulary(repaired, {
          dictionary: options.vocabularyTerms,
          brainEntities: options.brainEntities
        })
      : repaired
  const language = resolveLanguage(boosted, options.language)
  const spoken = formatSpokenNumbers(
    boosted,
    spokenNumberLanguage(language.code, boosted),
    options.customSpokenRules && options.customSpokenRules.length > 0
      ? { customSpokenRules: options.customSpokenRules }
      : undefined
  )
  const cleaned = cleanupDictationText(spoken, language.code)
  const baseCorrected = verifyNoInvention(spoken, cleaned) ? cleaned : collapseWhitespace(spoken)
  // Nothing left but punctuation or fillers: a silent or near-empty capture inserts nothing.
  if (stripFillerUnits(contentUnits(baseCorrected)).length === 0) return { kind: 'dropped', reason: 'silence' }

  let corrected = baseCorrected
  let transformed = false

  // Canonical text-intelligence sequence: pause segmentation -> ASR seam repairs -> self-corrections ->
  // number/currency styling -> optional surface polish -> spoken commands -> smart auto-lists ->
  // learned casing -> screen-name spelling -> question inference -> word-boundary integrity guard.
  if (options.wordTimings && options.wordTimings.length >= 2) {
    corrected = applyPauseSegmentation(corrected, options.wordTimings)
    transformed = true
  }

  if (options.seamRepair === true) {
    corrected = repairCollapsedRuns(corrected, knownTerms)
    corrected = repairFragmentedWords(corrected, knownTerms)
    corrected = repairSeamCasing(corrected)
    transformed = true
  }

  if (options.selfCorrections === true) {
    corrected = applySelfCorrections(corrected)
    transformed = true
    if (stripFillerUnits(contentUnits(corrected)).length === 0) {
      return { kind: 'dropped', reason: 'silence' }
    }
  }

  const guardBaseline = corrected

  if (options.numberStyling === true) {
    corrected = applyNumberAndCurrencyStyling(corrected)
    transformed = true
  }

  if (options.surface !== undefined || options.polishLevels !== undefined) {
    const surface: AppSurface = options.surface ?? 'default'
    const level = resolvePolishLevel(surface, options.polishLevels)
    const sourceForPolish = level === 'verbatim' && !transformed ? spoken : corrected
    corrected = applySurfacePolish(sourceForPolish, {
      surface,
      level,
      emailSignOff: options.emailSignOff,
      language: language.code
    })
    transformed = true
  }

  if (options.spokenCommands === true) {
    corrected = applySpokenCommands(corrected)
    transformed = true
  }

  if (options.autoLists === true) {
    corrected = applySmartAutoLists(corrected)
    transformed = true
  }

  if (options.learnedCasing && options.learnedCasing.length > 0) {
    corrected = applyLearnedCasing(corrected, options.learnedCasing)
    transformed = true
  }

  if (options.visibleNames && options.visibleNames.length > 0) {
    corrected = repairScreenNameSpelling(corrected, options.visibleNames)
    transformed = true
  }

  if (options.questionInference === true) {
    corrected = applyQuestionInference(corrected)
    transformed = true
  }

  if (transformed && corrected.trim().length > 0) {
    corrected = guardWordBoundaries(guardBaseline, corrected, knownTerms)
  }

  if (
    (options.smartLinks && options.smartLinks.length > 0) ||
    (options.voiceSnippets && options.voiceSnippets.length > 0)
  ) {
    corrected = expandSmartLinksAndSnippets(corrected, {
      smartLinks: options.smartLinks,
      voiceSnippets: options.voiceSnippets
    })
  }
  if (options.surrounding && options.smartSpacing !== false) {
    corrected = applySmartInsertionSpacing(corrected, options.surrounding)
  }

  return { kind: 'text', text: corrected, revisions: { raw, corrected }, language }
}

function collectKnownTerms(
  options: DictationPipelineOptions,
  extra: readonly string[] = []
): readonly string[] | undefined {
  const learned = options.learnedCasing ?? []
  const visible = options.visibleNames ?? []
  const vocab = options.vocabularyTerms ?? []
  const brain = options.brainEntities ?? []
  const ruleWritten = (options.customSpokenRules ?? []).filter((r) => r.enabled !== false).map((r) => r.written)
  if (
    learned.length === 0 &&
    visible.length === 0 &&
    vocab.length === 0 &&
    brain.length === 0 &&
    ruleWritten.length === 0 &&
    extra.length === 0
  ) {
    return undefined
  }
  return [...learned, ...visible, ...vocab, ...brain, ...ruleWritten, ...extra]
}

function refineSpoken(
  text: string,
  refine: ((text: string) => string) | undefined,
  knownTerms: readonly string[] | undefined
): string {
  if (!refine) return text
  try {
    const refined = refine(text)
    if (typeof refined !== 'string' || refined.trim().length === 0) return text
    const unwrapped = stripAssistantPreamble(refined, text)
    if (unwrapped.trim().length === 0) return text
    return guardWordBoundaries(text, unwrapped, knownTerms)
  } catch {
    return text
  }
}
