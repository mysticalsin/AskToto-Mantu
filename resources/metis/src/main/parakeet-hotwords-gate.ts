import { freemem, totalmem } from 'node:os'

const GIB = 1024 ** 3
const MIN_TOTAL = 16 * GIB
const MIN_FREE = 4 * GIB
const SAMPLE_RATE = 16_000
const MAX_WORD_CHANGES = 5
const MIN_PHONETIC_LEN = 4

const PHONETIC_PAIRS: Record<string, string> = {
  d: 't',
  b: 'p',
  v: 'f',
  g: 'k',
  z: 's',
  y: 'i',
  q: 'k',
  c: 'k'
}

export interface RamProbe {
  totalmem: () => number
  freemem: () => number
}

export interface HotwordStream {
  acceptWaveform: (payload?: unknown) => void
}

export interface HotwordRecognizer {
  createStream: () => HotwordStream
  decodeAsync: (stream: HotwordStream) => Promise<void>
  getResult: (stream: HotwordStream) => { text?: string } | null | undefined
  free?: () => void
}

export function canEnableHotwordRecognizer(args: { totalmem: number; freemem: number; vocabCount: number }): boolean {
  return args.totalmem >= MIN_TOTAL && args.freemem >= MIN_FREE && args.vocabCount > 0
}

function foldLetters(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
}

function phoneticKey(folded: string): string {
  const vowelNorm = folded.replace(/ou/g, 'o').replace(/x/g, 'ks')
  let out = ''
  let prev = ''
  for (const ch of vowelNorm) {
    const mapped = PHONETIC_PAIRS[ch] ?? ch
    if (mapped !== prev) {
      out += mapped
      prev = mapped
    }
  }
  return out
}

function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i]
    for (let j = 1; j <= b.length; j += 1) {
      const sub = prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, sub)
    }
    prev = row
  }
  return prev[b.length]
}

function tokensOf(text: string): string[] {
  return text.match(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu) ?? []
}

function termParts(term: string): string[] {
  return term
    .trim()
    .split(/[\s-]+/)
    .map((part) => foldLetters(part))
    .filter(Boolean)
}

function maxEditDistance(phoneticLength: number): number {
  if (phoneticLength < 5) return 0
  if (phoneticLength <= 9) return 1
  if (phoneticLength <= 14) return 2
  return 3
}

function hotwordTerms(vocab: readonly string[]): string[] {
  const out: string[] = []
  for (const raw of vocab) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    if (phoneticKey(termParts(trimmed).join('')).length < MIN_PHONETIC_LEN) continue
    out.push(trimmed)
  }
  return out
}

/** True when some span is an edit-distance or phonetic near-miss, and not already verbatim. */
export function hasVocabularyNearMiss(text: string, vocab: readonly string[]): boolean {
  const tokens = tokensOf(text)
  if (tokens.length === 0) return false
  for (const raw of hotwordTerms(vocab)) {
    const parts = termParts(raw)
    if (parts.length === 0 || parts.length > tokens.length) continue
    const termFold = parts.join('')
    const termPhone = phoneticKey(termFold)
    const maxDist = maxEditDistance(termPhone.length)
    for (let i = 0; i <= tokens.length - parts.length; i += 1) {
      const slice = tokens
        .slice(i, i + parts.length)
        .map((token) => foldLetters(token))
        .join('')
      if (!slice || slice === termFold) continue
      if (maxDist > 0 && editDistance(slice, termFold, maxDist) <= maxDist) return true
      if (phoneticKey(slice) === termPhone) return true
    }
  }
  return false
}

function wordsOf(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean)
}

function wordDistance(left: string[], right: string[]): number {
  const prev = Array.from({ length: right.length + 1 }, (_, j) => j)
  let row = prev
  for (let i = 1; i <= left.length; i += 1) {
    const next = [i]
    for (let j = 1; j <= right.length; j += 1) {
      const sub = row[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1)
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, sub)
    }
    row = next
  }
  return row[right.length]
}

function termAppears(text: string, term: string): boolean {
  const parts = termParts(term)
  if (parts.length === 0) return false
  const tokens = wordsOf(text).map((word) => foldLetters(word))
  for (let i = 0; i <= tokens.length - parts.length; i += 1) {
    if (parts.every((part, offset) => tokens[i + offset] === part)) return true
  }
  return false
}

/** Keep beam text only when it newly surfaces a vocabulary term and rewrites at most 5 words. */
export function acceptHotwordRedecode(greedyText: string, beamText: string, vocab: readonly string[]): string {
  const terms = hotwordTerms(vocab)
  const gained = terms.some((term) => termAppears(beamText, term) && !termAppears(greedyText, term))
  if (!gained) return greedyText
  if (wordDistance(wordsOf(greedyText), wordsOf(beamText)) > MAX_WORD_CHANGES) return greedyText
  return beamText
}

/** Flat BPE hotword lines. Newlines inside a term become spaces. `-1` keeps the default boost. */
export function buildHotwordsLines(vocab: readonly string[]): string {
  const lines: string[] = []
  for (const raw of hotwordTerms(vocab)) {
    const term = raw
      .replace(/[\r\n]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (term) lines.push(`${term} -1`)
  }
  return lines.join('\n')
}

function release(recognizer: HotwordRecognizer | null): void {
  try {
    recognizer?.free?.()
  } catch {
    /* a disposed recognizer must not surface to the decode path */
  }
}

export function createHotwordController(opts: {
  ram?: RamProbe
  idleMs?: number
  schedule?: (fn: () => void, ms: number) => unknown
  clearTimer?: (timer: unknown) => void
  createRecognizer: (lines: string) => HotwordRecognizer
}): {
  maybeRedecode: (greedyText: string, pcm: Float32Array, vocab: readonly string[]) => Promise<string>
  unload: () => void
} {
  const ram = opts.ram ?? { totalmem, freemem }
  const idleMs = opts.idleMs ?? 120_000
  const schedule = opts.schedule ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = opts.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>))
  let recognizer: HotwordRecognizer | null = null
  let linesKey = ''
  let timer: unknown = null

  function unload(): void {
    if (timer != null) clearTimer(timer)
    timer = null
    release(recognizer)
    recognizer = null
    linesKey = ''
  }

  function armIdle(): void {
    if (timer != null) clearTimer(timer)
    timer = schedule(() => {
      timer = null
      release(recognizer)
      recognizer = null
      linesKey = ''
    }, idleMs)
  }

  async function maybeRedecode(greedyText: string, pcm: Float32Array, vocab: readonly string[]): Promise<string> {
    const terms = hotwordTerms(vocab)
    const enabled = canEnableHotwordRecognizer({
      totalmem: ram.totalmem(),
      freemem: ram.freemem(),
      vocabCount: terms.length
    })
    if (!enabled || !hasVocabularyNearMiss(greedyText, terms)) return greedyText
    const lines = buildHotwordsLines(terms)
    try {
      if (!recognizer || linesKey !== lines) {
        release(recognizer)
        recognizer = opts.createRecognizer(lines)
        linesKey = lines
      }
      armIdle()
      const stream = recognizer.createStream()
      stream.acceptWaveform({ samples: pcm, sampleRate: SAMPLE_RATE })
      await recognizer.decodeAsync(stream)
      const beam = String(recognizer.getResult(stream)?.text ?? '').trim()
      return acceptHotwordRedecode(greedyText, beam, terms)
    } catch {
      return greedyText
    }
  }

  return { maybeRedecode, unload }
}
