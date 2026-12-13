/**
 * Pure, fast domain vocabulary booster for dictation transcripts.
 *
 * Accepts custom dictionary terms and Brain entities, then repairs split-token
 * ASR errors (e.g. "am aris" -> "Amaris", "ex com" -> "ExCom", "med pic" -> "MEDDPICC")
 * and near-homophone single-word mistakes using strict word-boundary, length,
 * disambiguation, and protected-span guards.
 */

export interface VocabBoostOptions {
  /** Custom user dictionary terms (canonical spellings). */
  readonly dictionary?: readonly string[]
  /** Domain entities from the Brain (people, accounts, acronyms, products). */
  readonly brainEntities?: readonly string[]
  /** Maximum replacements performed in one pass (default: 16). */
  readonly maxReplacements?: number
}

interface CandidateTerm {
  readonly canonical: string
  readonly folded: string
  readonly key: string
  readonly isMultiWord: boolean
  readonly foldedWords: readonly string[]
}

interface Token {
  readonly word: string
  readonly folded: string
  readonly start: number
  readonly end: number
}

interface Span {
  readonly start: number
  readonly end: number
}

const MIN_TERM_LENGTH = 4
const DEFAULT_MAX_REPLACEMENTS = 16

const WORD_TOKEN_RE = /[\p{L}\p{N}][\p{L}\p{N}\p{M}'’\-]*/gu

const PROTECTED_SPAN_PATTERNS: readonly RegExp[] = [
  /https?:\/\/[^\s<>)"']+/gi,
  /mailto:[^\s<>)"']+/gi,
  /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu,
  /(?<![\p{L}\p{N}_])@[\p{L}\p{N}._-]+/giu,
  /\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\b/gi
]

const STOPWORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'but',
  'by',
  'can',
  'do',
  'for',
  'from',
  'had',
  'has',
  'have',
  'he',
  'her',
  'his',
  'i',
  'if',
  'in',
  'into',
  'is',
  'it',
  'its',
  'me',
  'my',
  'no',
  'not',
  'of',
  'on',
  'or',
  'our',
  'out',
  'she',
  'so',
  'that',
  'the',
  'their',
  'them',
  'then',
  'there',
  'they',
  'this',
  'to',
  'up',
  'us',
  'was',
  'we',
  'were',
  'what',
  'when',
  'who',
  'will',
  'with',
  'you',
  'your'
])

const COMMON_PROSE_WORDS: ReadonlySet<string> = new Set([
  'about',
  'after',
  'again',
  'also',
  'always',
  'back',
  'because',
  'before',
  'being',
  'between',
  'both',
  'build',
  'call',
  'check',
  'clear',
  'client',
  'close',
  'code',
  'come',
  'could',
  'daily',
  'data',
  'date',
  'deal',
  'deck',
  'deep',
  'done',
  'down',
  'draft',
  'each',
  'email',
  'even',
  'every',
  'file',
  'find',
  'first',
  'follow',
  'found',
  'full',
  'give',
  'good',
  'great',
  'group',
  'hand',
  'have',
  'help',
  'here',
  'high',
  'home',
  'hour',
  'idea',
  'just',
  'keep',
  'kind',
  'know',
  'last',
  'late',
  'lead',
  'left',
  'less',
  'like',
  'line',
  'link',
  'list',
  'live',
  'local',
  'long',
  'look',
  'made',
  'mail',
  'main',
  'make',
  'many',
  'mark',
  'market',
  'mean',
  'meet',
  'meeting',
  'mode',
  'more',
  'most',
  'move',
  'much',
  'must',
  'name',
  'near',
  'need',
  'next',
  'nice',
  'note',
  'notes',
  'only',
  'open',
  'order',
  'other',
  'over',
  'page',
  'part',
  'pass',
  'path',
  'plan',
  'play',
  'point',
  'post',
  'price',
  'push',
  'quick',
  'rate',
  'read',
  'ready',
  'real',
  'report',
  'review',
  'right',
  'risk',
  'role',
  'room',
  'rule',
  'said',
  'same',
  'save',
  'scope',
  'send',
  'sent',
  'share',
  'ship',
  'short',
  'should',
  'show',
  'side',
  'sign',
  'since',
  'site',
  'size',
  'slide',
  'small',
  'some',
  'soon',
  'sort',
  'start',
  'state',
  'status',
  'stay',
  'step',
  'still',
  'stop',
  'such',
  'sure',
  'sync',
  'system',
  'take',
  'talk',
  'task',
  'team',
  'tell',
  'term',
  'test',
  'text',
  'than',
  'thank',
  'that',
  'them',
  'then',
  'there',
  'these',
  'they',
  'thing',
  'think',
  'this',
  'those',
  'three',
  'time',
  'today',
  'told',
  'took',
  'tool',
  'track',
  'true',
  'turn',
  'type',
  'under',
  'unit',
  'until',
  'update',
  'used',
  'user',
  'very',
  'view',
  'wait',
  'want',
  'week',
  'well',
  'went',
  'were',
  'what',
  'when',
  'where',
  'which',
  'while',
  'will',
  'with',
  'word',
  'work',
  'would',
  'write',
  'year',
  'your'
])

function foldToken(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

/** Phonetic key tuned for domain terms, acronyms, and brand names. */
export function vocabSoundKey(raw: string): string {
  let s = foldToken(raw).replace(/[0-9]/g, '')
  if (!s) return ''
  s = s.replace(/ph/g, 'f')
  s = s.replace(/ck/g, 'k')
  s = s.replace(/th/g, 't')
  s = s.replace(/qu/g, 'kw')
  s = s.replace(/x/g, 'ks')
  s = s.replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k')
  s = s.replace(/h/g, '')
  s = s.replace(/y/g, 'i')
  s = s.replace(/z/g, 's')
  s = s.replace(/v/g, 'f')
  s = s.replace(/(?:ie|ei)$/, 'i')
  s = s.replace(/(.)\1+/g, '$1')
  return s
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length
  const prev = new Array<number>(b.length + 1)
  const curr = new Array<number>(b.length + 1)
  for (let j = 0; j <= b.length; j += 1) prev[j] = j
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1
      curr[j] = Math.min((prev[j] as number) + 1, (curr[j - 1] as number) + 1, (prev[j - 1] as number) + cost)
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j] as number
  }
  return prev[b.length] as number
}

function findProtectedSpans(text: string): Span[] {
  const spans: Span[] = []
  for (const pattern of PROTECTED_SPAN_PATTERNS) {
    pattern.lastIndex = 0
    for (const match of text.matchAll(pattern)) {
      const start = match.index ?? 0
      spans.push({ start, end: start + match[0].length })
    }
  }
  return spans
}

function overlapsAny(start: number, end: number, spans: readonly Span[]): boolean {
  for (const s of spans) {
    if (start < s.end && end > s.start) return true
  }
  return false
}

function isSentenceInitial(text: string, offset: number): boolean {
  const before = text.slice(0, offset)
  return offset === 0 || /(?:^|[.!?]\s+|\n(?:- )?)[("'\u201C\u2018]*$/.test(before)
}

function buildCandidates(options: VocabBoostOptions): CandidateTerm[] {
  const combined = [...(options.dictionary ?? []), ...(options.brainEntities ?? [])]
  const seenFolded = new Set<string>()
  const out: CandidateTerm[] = []
  for (const raw of combined) {
    const canonical = raw.trim().replace(/\s+/g, ' ')
    if (!canonical) continue
    const folded = foldToken(canonical)
    if (folded.length < MIN_TERM_LENGTH) continue
    const dedupeKey = `${canonical.includes(' ') ? 'm:' : 's:'}${folded}`
    if (seenFolded.has(dedupeKey)) continue
    seenFolded.add(dedupeKey)
    const parts = canonical.split(' ').map(foldToken).filter(Boolean)
    out.push({
      canonical,
      folded,
      key: vocabSoundKey(folded),
      isMultiWord: parts.length > 1,
      foldedWords: parts
    })
  }
  return out
}

function matchSingleTerm(
  foldedInput: string,
  candidates: readonly CandidateTerm[],
  allowPhonetic: boolean
): CandidateTerm | null {
  if (foldedInput.length < MIN_TERM_LENGTH) return null
  for (const c of candidates) {
    if (!c.isMultiWord && c.folded === foldedInput) return c
  }
  if (!allowPhonetic) return null
  const inputKey = vocabSoundKey(foldedInput)
  if (inputKey.length < 3) return null
  const matches: CandidateTerm[] = []
  for (const c of candidates) {
    if (c.isMultiWord) continue
    const maxLenDelta = c.folded.length >= 7 ? 3 : 2
    if (Math.abs(foldedInput.length - c.folded.length) > maxLenDelta) continue
    if (c.key !== inputKey) continue
    const maxDist = c.folded.length >= 7 ? 3 : 2
    if (levenshtein(foldedInput, c.folded) <= maxDist) {
      matches.push(c)
    }
  }
  return matches.length === 1 ? (matches[0] as CandidateTerm) : null
}

/**
 * Repairs split-token and near-homophone ASR errors using custom dictionary + Brain entities.
 */
export function boostDomainVocabulary(text: string, options: VocabBoostOptions): string {
  if (!text) return text
  const candidates = buildCandidates(options)
  if (candidates.length === 0) return text

  const maxReplacements = options.maxReplacements ?? DEFAULT_MAX_REPLACEMENTS
  const protectedSpans = findProtectedSpans(text)
  const tokens: Token[] = []
  for (const match of text.matchAll(WORD_TOKEN_RE)) {
    const start = match.index ?? 0
    tokens.push({
      word: match[0],
      folded: foldToken(match[0]),
      start,
      end: start + match[0].length
    })
  }
  if (tokens.length === 0) return text

  const singleCandidates = candidates.filter((c) => !c.isMultiWord)
  const multiCandidates = candidates
    .filter((c) => c.isMultiWord)
    .sort((a, b) => b.foldedWords.length - a.foldedWords.length)

  const edits: Array<{ start: number; end: number; replacement: string }> = []
  let i = 0

  while (i < tokens.length && edits.length < maxReplacements) {
    const tok = tokens[i] as Token
    if (overlapsAny(tok.start, tok.end, protectedSpans)) {
      i += 1
      continue
    }

    // 1. Multi-word canonical entity casing alignment (e.g. "mantu group" -> "Mantu Group").
    let matchedMulti = false
    for (const mc of multiCandidates) {
      const len = mc.foldedWords.length
      if (i + len > tokens.length) continue
      const slice = tokens.slice(i, i + len)
      const spanStart = slice[0]!.start
      const spanEnd = slice[len - 1]!.end
      if (overlapsAny(spanStart, spanEnd, protectedSpans)) continue
      let contiguous = true
      for (let k = 0; k < len - 1; k += 1) {
        if (!/^[ \t]+$/.test(text.slice(slice[k]!.end, slice[k + 1]!.start))) {
          contiguous = false
          break
        }
      }
      if (!contiguous) continue
      if (slice.every((t, idx) => t.folded === mc.foldedWords[idx])) {
        const originalSpan = text.slice(spanStart, spanEnd)
        if (originalSpan !== mc.canonical) {
          edits.push({ start: spanStart, end: spanEnd, replacement: mc.canonical })
        }
        i += len
        matchedMulti = true
        break
      }
    }
    if (matchedMulti) continue

    // 2. Split-token repair (2 or 3 adjacent tokens -> single canonical term, e.g. "am aris" -> "Amaris").
    let matchedSplit = false
    for (const width of [3, 2]) {
      if (i + width > tokens.length) continue
      const slice = tokens.slice(i, i + width)
      const spanStart = slice[0]!.start
      const spanEnd = slice[width - 1]!.end
      if (overlapsAny(spanStart, spanEnd, protectedSpans)) continue
      let contiguous = true
      for (let k = 0; k < width - 1; k += 1) {
        if (!/^[ \t-]+$/.test(text.slice(slice[k]!.end, slice[k + 1]!.start))) {
          contiguous = false
          break
        }
      }
      if (!contiguous) continue
      // Never fuse a span consisting solely of common stopwords or common prose words.
      if (slice.every((t) => STOPWORDS.has(t.folded))) continue
      if (slice.every((t) => COMMON_PROSE_WORDS.has(t.folded) && t.folded.length >= 4)) continue
      const joined = slice.map((t) => t.folded).join('')
      const hit = matchSingleTerm(joined, singleCandidates, true)
      if (!hit) continue
      const originalSpan = text.slice(spanStart, spanEnd)
      if (originalSpan !== hit.canonical) {
        edits.push({ start: spanStart, end: spanEnd, replacement: hit.canonical })
      }
      i += width
      matchedSplit = true
      break
    }
    if (matchedSplit) continue

    // 3. Single-token exact folded or near-homophone repair.
    if (tok.folded.length >= MIN_TERM_LENGTH) {
      const allowPhonetic = !COMMON_PROSE_WORDS.has(tok.folded) && !STOPWORDS.has(tok.folded)
      const hit = matchSingleTerm(tok.folded, singleCandidates, allowPhonetic)
      if (hit && tok.word !== hit.canonical) {
        const wouldLowercaseInitial =
          isSentenceInitial(text, tok.start) && /^\p{Lu}/u.test(tok.word) && /^\p{Ll}/u.test(hit.canonical)
        if (!wouldLowercaseInitial) {
          edits.push({ start: tok.start, end: tok.end, replacement: hit.canonical })
        }
      }
    }

    i += 1
  }

  if (edits.length === 0) return text
  let out = ''
  let cursor = 0
  for (const edit of edits) {
    out += text.slice(cursor, edit.start) + edit.replacement
    cursor = edit.end
  }
  out += text.slice(cursor)
  return out
}
