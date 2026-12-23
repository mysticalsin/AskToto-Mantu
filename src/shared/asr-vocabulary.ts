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

/**
 * Builds a bounded comma-separated Whisper initial prompt without cutting a word in half. Each term gives its first
 * word only: primed with "Given Surname", the model writes the surname when it hears the given name alone. A full
 * name that is spoken and misspelled is still repaired after decoding (asr-term-corrector.ts).
 */
export function buildWhisperInitialPrompt(
  terms: readonly string[],
  maxChars: number = MAX_WHISPER_PROMPT_CHARS
): string {
  const clean = normalizeAsrVocabulary(terms)
  if (clean.length === 0 || maxChars <= 0) return ''
  let out = ''
  const primed = new Set<string>()
  for (const term of clean) {
    const words = term.split(/\s+/)
    const word = words.find((w) => w.length >= 3) ?? words[0]
    if (primed.has(word.toLowerCase())) continue
    const candidate = out ? `${out}, ${word}` : word
    if (candidate.length > maxChars) break
    primed.add(word.toLowerCase())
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
  decode?: (ids: number[], options?: { skip_special_tokens?: boolean }) => string
}

export interface WhisperDecoderPrompt {
  ids: number[]
  promptText: string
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
 * Builds Whisper decoder_input_ids:
 * `[<|startofprev|>, ...promptTokens, <|sot|>, <|lang|>, <|task|>, <|notimestamps|>]`.
 * Returns null when un-pinned, the prompt is empty, or the pipeline has no tokenizer metadata.
 * Prompt tokens are whole terms only and never exceed 100. `promptText` is the text of those ids.
 */
function encodeWholeTerms(
  tokenizer: WhisperTokenizerLike,
  prompt: string
): { ids: number[]; promptText: string } | null {
  if (!tokenizer.encode) return null
  const terms = prompt
    .split(/,\s*/)
    .map((term) => term.trim())
    .filter(Boolean)
  const pieces = terms.length > 0 ? terms : [prompt]
  let kept: string[] = []
  let ids: number[] | null = null
  for (const term of pieces) {
    const candidate = kept.length === 0 ? term : `${kept.join(', ')}, ${term}`
    let next: number[]
    try {
      next = tokenizer.encode(candidate, { add_special_tokens: false })
    } catch {
      break
    }
    if (!Array.isArray(next) || next.length === 0 || next.length > MAX_WHISPER_PROMPT_TOKENS) break
    if (!next.every((id) => typeof id === 'number' && Number.isInteger(id))) break
    kept.push(term)
    ids = next
  }
  if (!ids || kept.length === 0) return null
  let promptText = kept.join(', ')
  if (tokenizer.decode) {
    try {
      const decoded = tokenizer.decode(ids, { skip_special_tokens: true })
      if (typeof decoded === 'string' && decoded.trim()) promptText = decoded.trim()
    } catch {
      /* joined terms are the exact text that was encoded */
    }
  }
  return { ids, promptText }
}

export function buildWhisperDecoderInputIds(
  pipeline: unknown,
  prompt: string,
  language?: string,
  task = 'transcribe'
): WhisperDecoderPrompt | null {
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

  const bounded = encodeWholeTerms(tokenizer, cleanPrompt)
  if (!bounded) return null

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

  const all = [startOfPrev, ...bounded.ids, ...initTokens]
  if (!all.every((id) => typeof id === 'number' && Number.isInteger(id))) return null
  return { ids: all, promptText: bounded.promptText }
}
