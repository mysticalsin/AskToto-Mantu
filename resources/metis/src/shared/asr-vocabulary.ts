/**
 * Shared read-only vocabulary contract and Whisper initial-prompt helpers.
 *
 * Keeps vocabulary normalization, Whisper decoder_input_ids prompt construction, and prompt-prefix
 * stripping in one pure module shared by main (whisper-import, whisper-asr-host, parakeet) and the
 * renderer Whisper Web Worker. Zero I/O, zero state.
 */

/** Read-only source of domain terms (people, company/product names, personal dictionary) for ASR engines. */
export interface AsrVocabularyProvider {
  readonly getTerms: () => readonly string[] | Promise<readonly string[]>
}

export const MAX_ASR_VOCABULARY_TERMS = 128
export const MAX_WHISPER_PROMPT_CHARS = 480
export const MAX_WHISPER_PROMPT_TOKENS = 100

const MIN_TERM_LENGTH = 2
const MAX_TERM_LENGTH = 64

function foldKey(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
}

/** Prefer spellings with uppercase letters or non-ASCII accents when two entries share the same folded key. */
function richnessScore(term: string): number {
  let score = 0
  if (/\p{Lu}/u.test(term)) score += 2
  if (/[^\x00-\x7f]/.test(term)) score += 2
  if (/[\s-]/.test(term)) score += 1
  return score
}

/**
 * Cleans, deduplicates, and bounds a list of custom vocabulary terms.
 * Preserves first-seen priority order while upgrading a folded duplicate to a richer canonical spelling
 * (for example, "metis" followed by "Métis" keeps "Métis" at the earlier slot).
 */
export function normalizeAsrVocabulary(
  terms: readonly string[],
  maxTerms: number = MAX_ASR_VOCABULARY_TERMS
): string[] {
  if (maxTerms <= 0 || terms.length === 0) return []
  const out: string[] = []
  const indexByKey = new Map<string, number>()

  for (const raw of terms) {
    if (typeof raw !== 'string') continue
    const cleaned = raw
      .normalize('NFC')
      .replace(/[\x00-\x1f\x7f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (cleaned.length < MIN_TERM_LENGTH || cleaned.length > MAX_TERM_LENGTH) continue
    const key = foldKey(cleaned)
    if (key.length < MIN_TERM_LENGTH) continue

    const existingIndex = indexByKey.get(key)
    if (existingIndex !== undefined) {
      if (richnessScore(cleaned) > richnessScore(out[existingIndex])) {
        out[existingIndex] = cleaned
      }
      continue
    }
    if (out.length >= maxTerms) break
    indexByKey.set(key, out.length)
    out.push(cleaned)
  }
  return out
}

/** Builds a bounded comma-separated Whisper initial prompt without cutting a term in half. */
export function buildWhisperInitialPrompt(
  terms: readonly string[],
  maxChars: number = MAX_WHISPER_PROMPT_CHARS
): string {
  const clean = normalizeAsrVocabulary(terms)
  if (clean.length === 0 || maxChars <= 0) return ''
  let out = ''
  for (const term of clean) {
    const candidate = out ? `${out}, ${term}` : term
    if (candidate.length > maxChars) break
    out = candidate
  }
  return out
}

/**
 * Strips the echoed initial prompt prefix that Whisper emits when primed via `decoder_input_ids`.
 * Leaves text untouched unless the beginning matches the prompt (exact or accent/punctuation-folded).
 */
export function stripWhisperPromptPrefix(text: string, prompt: string): string {
  const trimmed = text.trim()
  const cleanPrompt = prompt.trim()
  if (!trimmed || !cleanPrompt) return trimmed

  if (trimmed.startsWith(cleanPrompt)) {
    const rest = trimmed.slice(cleanPrompt.length)
    if (rest.length === 0 || !/[\p{L}\p{N}]/u.test(rest[0])) {
      return rest.replace(/^[\s.,;:]+/, '').trim()
    }
  }

  const targetKey = foldKey(cleanPrompt)
  if (!targetKey) return trimmed

  let matched = ''
  let cutAt = -1
  let idx = 0
  for (const ch of trimmed) {
    idx += ch.length
    const folded = foldKey(ch)
    if (!folded) continue
    matched += folded
    if (!targetKey.startsWith(matched)) return trimmed
    if (matched.length === targetKey.length) {
      cutAt = idx
      break
    }
  }
  if (cutAt < 0) return trimmed
  const rest = trimmed.slice(cutAt)
  if (rest.length > 0 && /[\p{L}\p{N}]/u.test(rest[0])) return trimmed
  return rest.replace(/^[\s.,;:]+/, '').trim()
}

interface WhisperTokenizerLike {
  model?: { tokens_to_ids?: { get?: (token: string) => number | undefined } }
  encode?: (text: string, options?: { add_special_tokens?: boolean }) => number[]
}

interface WhisperGenerationConfigLike {
  decoder_start_token_id?: number
  no_timestamps_token_id?: number
  is_multilingual?: boolean
  lang_to_id?: Record<string, number>
  task_to_id?: Record<string, number>
}

interface WhisperPipelineLike {
  tokenizer?: WhisperTokenizerLike
  model?: {
    generation_config?: WhisperGenerationConfigLike
    _retrieve_init_tokens?: (config: Record<string, unknown>) => number[]
  }
}

const COMMON_LANG_CODES: Readonly<Record<string, string>> = {
  english: 'en',
  french: 'fr',
  portuguese: 'pt',
  spanish: 'es',
  german: 'de',
  italian: 'it',
  dutch: 'nl',
  polish: 'pl',
  arabic: 'ar',
  chinese: 'zh',
  japanese: 'ja',
  korean: 'ko',
  hindi: 'hi',
  russian: 'ru',
  turkish: 'tr'
}

/**
 * Builds Whisper `decoder_input_ids` = `[<|startofprev|>, ...promptTokens, <|sot|>, <|lang|>, <|task|>, <|notimestamps|>]`
 * for `@huggingface/transformers` pipelines. Returns null when un-pinned (no language), prompt is empty,
 * or the pipeline does not expose Whisper tokenizer/generation metadata (e.g. unit-test stubs).
 */
export function buildWhisperDecoderInputIds(
  pipeline: unknown,
  prompt: string,
  language?: string,
  task = 'transcribe'
): number[] | null {
  const cleanPrompt = prompt.trim()
  const cleanLang = language?.trim().toLowerCase()
  if (!cleanPrompt || !cleanLang) return null
  if (!pipeline || (typeof pipeline !== 'object' && typeof pipeline !== 'function')) return null

  const pipe = pipeline as WhisperPipelineLike
  const tokenizer = pipe.tokenizer
  const model = pipe.model
  const gc = model?.generation_config
  if (!tokenizer?.encode || !gc) return null

  const startOfPrev = tokenizer.model?.tokens_to_ids?.get?.('<|startofprev|>')
  if (typeof startOfPrev !== 'number' || !Number.isInteger(startOfPrev)) return null

  let promptTokens: number[]
  try {
    promptTokens = tokenizer.encode(cleanPrompt, { add_special_tokens: false })
  } catch {
    return null
  }
  if (!Array.isArray(promptTokens) || promptTokens.length === 0) return null
  const boundedPrompt = promptTokens.slice(0, MAX_WHISPER_PROMPT_TOKENS)

  let initTokens: number[] | null = null
  if (typeof model?._retrieve_init_tokens === 'function') {
    try {
      initTokens = model._retrieve_init_tokens({
        ...gc,
        language: cleanLang,
        task,
        return_timestamps: false
      })
    } catch {
      initTokens = null
    }
  }
  if (!initTokens) {
    const code = COMMON_LANG_CODES[cleanLang] ?? (cleanLang.length === 2 ? cleanLang : undefined)
    const langId = code ? gc.lang_to_id?.[`<|${code}|>`] : undefined
    const taskId = gc.task_to_id?.[task]
    const sot = gc.decoder_start_token_id
    const notts = gc.no_timestamps_token_id
    if (typeof sot !== 'number' || typeof langId !== 'number' || typeof taskId !== 'number') return null
    initTokens = typeof notts === 'number' ? [sot, langId, taskId, notts] : [sot, langId, taskId]
  }

  const all = [startOfPrev, ...boundedPrompt, ...initTokens]
  return all.every((id) => typeof id === 'number' && Number.isInteger(id)) ? all : null
}
