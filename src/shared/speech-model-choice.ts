/** Picks the speech model this PC can keep up with. Pure: callers pass the hardware readings. */
import { adaptiveDeviceBudget, marketedRamGB } from './device-budget'
import { SPEECH_MODELS, type SpeechModelEngine, type SpeechModelId, type SpeechModelRow } from './speech-model-table'
import { whisperIsoLanguageCode } from './whisper-device-tier'

/** Both sides of a call are decoded one after the other, so one side may use at most half of real time. */
export const LIVE_MAX_REAL_TIME_FACTOR = 0.5

export interface SpeechPcFacts {
  readonly totalMemoryBytes: number
  readonly availableMemoryBytes: number
  readonly cpuCores: number
  readonly freeDiskBytes?: number | null
}

/** Decode time divided by speech time, as measured on this PC for one model. */
export interface SpeechSpeed {
  readonly modelId: SpeechModelId
  readonly realTimeFactor: number
}

export interface SpeechChoiceInput {
  readonly pc: SpeechPcFacts
  /** The `asrLanguage` setting: a language name, a code, or 'auto'. */
  readonly language: string
  /** The computer's language, which is what an automatic language starts from. */
  readonly osLocale?: string | null
  readonly speed?: SpeechSpeed | null
  /** An organization lock on the transcription engine. */
  readonly lockedEngine?: SpeechModelEngine | 'apple'
  readonly cloudOnly?: boolean
  readonly table?: readonly SpeechModelRow[]
}

export type SpeechModelProblem =
  /** The part of Métis that runs the model is not on this computer. */
  'component' | 'language' | 'language-detection' | 'memory' | 'cores' | 'free-memory' | 'disk' | 'slow'

export interface SpeechModelChoice {
  /** Null when no on-device model applies (cloud only, or a locked engine without a download). */
  readonly model: SpeechModelRow | null
  /** A low-end or slow PC: dictation and voice commands should use the live model too. */
  readonly weak: boolean
}

function languageProblem(row: SpeechModelRow, input: SpeechChoiceInput): SpeechModelProblem | null {
  const iso = whisperIsoLanguageCode(input.language)
  if (!iso) {
    const os = whisperIsoLanguageCode(input.osLocale)
    return row.detectsLanguage || (row.autoLanguages && (!os || row.autoLanguages.includes(os)))
      ? null
      : 'language-detection'
  }
  return row.languages === 'all' || row.languages.includes(iso) ? null : 'language'
}

/** This model's real-time factor on this PC: measured, or scaled from the measured one. Null when unknown. */
function expectedRealTimeFactor(row: SpeechModelRow, input: SpeechChoiceInput): number | null {
  const speed = input.speed
  if (!speed) return null
  if (row.id === speed.modelId) return speed.realTimeFactor
  const measured = (input.table ?? SPEECH_MODELS).find((candidate) => candidate.id === speed.modelId)
  if (!measured || row.costVsBase === null || measured.costVsBase === null) return null
  return (speed.realTimeFactor * row.costVsBase) / measured.costVsBase
}

function fallsBehind(row: SpeechModelRow, input: SpeechChoiceInput): boolean {
  const own = expectedRealTimeFactor(row, input)
  if (own !== null) return own > LIVE_MAX_REAL_TIME_FACTOR
  // Without a measured cost, a model no smaller than one that falls behind is taken to fall behind too.
  return (input.table ?? SPEECH_MODELS).some(
    (other) =>
      other.downloadBytes <= row.downloadBytes &&
      (expectedRealTimeFactor(other, input) ?? 0) > LIVE_MAX_REAL_TIME_FACTOR
  )
}

/** Why this model is not chosen automatically here. Empty means it fits. */
export function speechModelProblems(row: SpeechModelRow, input: SpeechChoiceInput): SpeechModelProblem[] {
  const { pc } = input
  const problems: SpeechModelProblem[] = []
  const language = languageProblem(row, input)
  if (language) problems.push(language)
  if (marketedRamGB(pc.totalMemoryBytes) < row.minRamGB) problems.push('memory')
  if (pc.cpuCores < row.minCores) problems.push('cores')
  if (pc.availableMemoryBytes < row.minFreeMemoryBytes) problems.push('free-memory')
  if (typeof pc.freeDiskBytes === 'number' && pc.freeDiskBytes < row.minFreeDiskBytes) problems.push('disk')
  if (fallsBehind(row, input)) problems.push('slow')
  return problems
}

/** May Métis pick this model by itself for this language? A person may pick any. */
function automaticFor(row: SpeechModelRow, input: SpeechChoiceInput): boolean {
  // An automatic language starts from the computer's, so that one has to be measured too.
  const iso = whisperIsoLanguageCode(input.language) || whisperIsoLanguageCode(input.osLocale)
  return row.automatic !== false && (!iso || !row.autoLanguages || row.autoLanguages.includes(iso))
}

export function chooseSpeechModel(input: SpeechChoiceInput): SpeechModelChoice {
  const table = input.table ?? SPEECH_MODELS
  const tier = adaptiveDeviceBudget(input.pc.cpuCores, marketedRamGB(input.pc.totalMemoryBytes)).tier
  const weak =
    tier === 'ultra-low-end' || tier === 'low-end' || (input.speed?.realTimeFactor ?? 0) > LIVE_MAX_REAL_TIME_FACTOR
  if (input.cloudOnly) return { model: null, weak }
  const allowed = input.lockedEngine ? table.filter((row) => row.engine === input.lockedEngine) : table
  const fits = allowed.filter((row) => automaticFor(row, input) && speechModelProblems(row, input).length === 0)
  if (fits.length > 0) return { model: fits.reduce((best, row) => (row.quality > best.quality ? row : best)), weak }
  // Nothing fits: the smallest model that can at least hear the language.
  const speaks = allowed.filter((row) => !languageProblem(row, input))
  const measured = speaks.filter((row) => automaticFor(row, input))
  const pool = measured.length > 0 ? measured : speaks.length > 0 ? speaks : allowed
  const model = pool.reduce<SpeechModelRow | null>(
    (smallest, row) => (!smallest || row.downloadBytes < smallest.downloadBytes ? row : smallest),
    null
  )
  return { model, weak }
}

/** One step down for an engine Métis chose itself and this PC cannot keep up with. Null: stay. Never up. */
export function steppedDownEngine(
  engine: string,
  realTimeFactor: number,
  input: Pick<SpeechChoiceInput, 'pc' | 'language' | 'osLocale'>
): 'cohere' | 'tinyasr' | 'whisper' | null {
  if (!(realTimeFactor > LIVE_MAX_REAL_TIME_FACTOR)) return null
  if (engine !== 'parakeet' && engine !== 'cohere') return null
  const fits = (name: SpeechModelEngine): boolean => {
    const row = SPEECH_MODELS.find((candidate) => candidate.engine === name)!
    return automaticFor(row, input) && speechModelProblems(row, input).length === 0
  }
  if (engine === 'parakeet' && fits('cohere')) return 'cohere'
  return fits('tinyasr') ? 'tinyasr' : 'whisper'
}
