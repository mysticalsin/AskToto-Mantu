/**
 * Decode-time vocabulary and French language hint.
 * Pure: no I/O, no logs, no network. The post-pass corrector still runs after decode.
 */

/** Names biased while decoding. Short everyday words stay off the post-pass list. */
export const DECODE_BIAS_TERMS: readonly string[] = ['Métis', 'Mantu', 'Dust', 'Azure DevOps', 'Teams']

const WORD_BOUNDARY = '\u2581'
const MAX_HOTWORD_LINES = 64
const MAX_TAG_LENGTH = 32

export interface FrenchHintInput {
  session?: string | null
  osLocale?: string | null
  detected?: string | null
}

function languageTag(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (/[\u0000-\u001f\u007f]/.test(value)) return null
  const trimmed = value.trim().toLowerCase()
  if (!trimmed || trimmed.length > MAX_TAG_LENGTH) return null
  const base = trimmed.replace(/_/g, '-').split('.')[0]
  if (base === 'français') return 'français'
  if (!/^[a-z][a-z-]{0,31}$/.test(base)) return null
  return base
}

function isFrenchTag(tag: string | null): boolean {
  if (!tag) return false
  return (
    tag === 'fr' ||
    tag === 'fra' ||
    tag === 'french' ||
    tag === 'francais' ||
    tag === 'français' ||
    tag.startsWith('fr-')
  )
}

function isExplicitNonFrench(tag: string | null): boolean {
  if (!tag || tag === 'auto' || tag === 'und') return false
  return !isFrenchTag(tag)
}

/**
 * French when the session pin, the OS locale, or a detection says French.
 * An explicit non-French session pin blocks the OS locale and still yields to a French detection.
 */
export function resolveFrenchLanguageHint(input: FrenchHintInput = {}): 'fr' | null {
  const session = languageTag(input.session)
  const detected = languageTag(input.detected)
  const osLocale = languageTag(input.osLocale)
  if (isFrenchTag(session) || isFrenchTag(detected)) return 'fr'
  if (isExplicitNonFrench(session)) return null
  if (isFrenchTag(osLocale)) return 'fr'
  return null
}

/** Sherpa token lines are `piece id`. A piece may contain spaces; the id is the trailing integer. */
export function parseTokenPieces(text: string): Set<string> {
  const pieces = new Set<string>()
  if (typeof text !== 'string' || text.length === 0) return pieces
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (!line) continue
    const split = line.lastIndexOf(' ')
    if (split > 0 && /^\d+$/.test(line.slice(split + 1))) {
      const piece = line.slice(0, split)
      if (piece) pieces.add(piece)
      continue
    }
    pieces.add(line)
  }
  return pieces
}

function cleanTerm(raw: string): string | null {
  if (typeof raw !== 'string') return null
  const cleaned = raw
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length < 2 || cleaned.length > 64) return null
  if (cleaned.includes('/') || cleaned.includes(':')) return null
  return cleaned
}

interface PieceEntry {
  bytes: Uint8Array
  text: string
  score: number
}

const utf8 = new TextEncoder()
const indexCache = new WeakMap<ReadonlySet<string>, Map<number, PieceEntry[]>>()

/** A piece the native vocab parser can read as one token plus a score. */
function vocabPiece(piece: string): boolean {
  if (!piece || /\s/u.test(piece)) return false
  const head = piece[0]
  return head !== ':' && head !== '#' && head !== '@'
}

/** Longer pieces outscore every split of themselves, so segmentation stays whole tokens. */
export function bpePieceScore(piece: string): number {
  const size = utf8.encode(piece).length
  return size > 0 ? size * size : 0
}

function cachedPieceIndex(pieces: ReadonlySet<string>): Map<number, PieceEntry[]> {
  const cached = indexCache.get(pieces)
  if (cached) return cached
  const built = pieceIndex(pieces)
  indexCache.set(pieces, built)
  return built
}

function pieceIndex(pieces: ReadonlySet<string>): Map<number, PieceEntry[]> {
  const index = new Map<number, PieceEntry[]>()
  for (const text of pieces) {
    if (!vocabPiece(text)) continue
    const bytes = utf8.encode(text)
    const key = bytes[0]
    const entry = { bytes, text, score: bytes.length * bytes.length }
    const list = index.get(key)
    if (list) list.push(entry)
    else index.set(key, [entry])
  }
  return index
}

/** Same segmentation the native encoder uses after it prefixes a word boundary. */
function segmentPrefixed(text: string, index: Map<number, PieceEntry[]>): string[] | null {
  const bytes = utf8.encode(text)
  const n = bytes.length
  if (n === 0) return null
  const next = new Int32Array(n + 1).fill(-1)
  const score = new Float64Array(n + 1)
  const which: string[] = new Array(n)
  for (let i = 0; i < n; i += 1) score[i] = Number.NEGATIVE_INFINITY
  for (let i = n - 1; i >= 0; i -= 1) {
    const candidates = index.get(bytes[i])
    if (!candidates) continue
    let best = Number.NEGATIVE_INFINITY
    let bestNext = -1
    let bestText = ''
    for (const piece of candidates) {
      const size = piece.bytes.length
      if (i + size > n) continue
      let same = true
      for (let k = 0; k < size; k += 1) {
        if (bytes[i + k] !== piece.bytes[k]) {
          same = false
          break
        }
      }
      if (!same) continue
      const total = piece.score + score[i + size]
      if (total > best) {
        best = total
        bestNext = i + size
        bestText = piece.text
      }
    }
    if (bestNext >= 0) {
      score[i] = best
      next[i] = bestNext
      which[i] = bestText
    }
  }
  if (next[0] < 0) return null
  const out: string[] = []
  for (let i = 0; i < n; ) {
    const token = which[i]
    if (!token || next[i] < 0) return null
    out.push(token)
    i = next[i]
  }
  return out
}

function wordFits(word: string, tokens: string[]): boolean {
  const letters = [...word].length
  const limit = Math.max(2, Math.ceil(letters / 1.5))
  return tokens.length > 0 && tokens.length <= limit
}

function encodedTokens(term: string, index: Map<number, PieceEntry[]>): string[] | null {
  const cleaned = cleanTerm(term)
  if (!cleaned || index.size === 0) return null
  const tokens: string[] = []
  for (const word of cleaned.split(' ')) {
    const encoded = segmentPrefixed(`${WORD_BOUNDARY}${word}`, index)
    if (!encoded || !wordFits(word, encoded)) return null
    tokens.push(...encoded)
  }
  return tokens
}

function phraseSurfaces(term: string): string[] {
  const cleaned = cleanTerm(term)
  if (!cleaned) return []
  const lower = cleaned.toLowerCase()
  const plain = lower.normalize('NFD').replace(/\p{M}/gu, '')
  const out: string[] = []
  for (const item of [cleaned, lower, plain]) {
    if (!out.includes(item)) out.push(item)
  }
  return out
}

/** Space-separated token pieces, or null when the term cannot be biased safely. */
export function encodeHotwordPhrase(term: string, pieces: ReadonlySet<string>): string | null {
  const tokens = encodedTokens(term, cachedPieceIndex(pieces))
  return tokens ? tokens.join(' ') : null
}

/**
 * Plain phrases, one per line. The native encoder adds the word boundary and
 * segments with the vocab file. Bias terms come first, then the caller list.
 */
export function hotwordFileBody(terms: readonly string[], pieces: ReadonlySet<string>): string {
  const index = cachedPieceIndex(pieces)
  if (index.size === 0) return ''
  const lines: string[] = []
  const seen = new Set<string>()
  for (const raw of [...DECODE_BIAS_TERMS, ...terms]) {
    for (const surface of phraseSurfaces(raw)) {
      const tokens = encodedTokens(surface, index)
      if (!tokens) continue
      const key = tokens.join(' ')
      if (seen.has(key)) continue
      seen.add(key)
      lines.push(surface)
      if (lines.length >= MAX_HOTWORD_LINES) return lines.join('\n')
    }
  }
  return lines.join('\n')
}

/** `piece score` lines. A spaced or marked piece would make the native loader exit. */
export function bpeVocabBody(pieces: ReadonlySet<string>): string {
  const lines: string[] = []
  for (const piece of pieces) {
    if (!vocabPiece(piece)) continue
    const score = bpePieceScore(piece)
    if (score <= 0) continue
    lines.push(`${piece} ${score}`)
  }
  return lines.join('\n')
}
