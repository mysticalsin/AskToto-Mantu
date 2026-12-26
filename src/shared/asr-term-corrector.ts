/**
 * Vocabulary corrector for speech-to-text output. Parakeet and Whisper take no vocabulary, so product names and
 * people come back as near misses ("Mantue", "Azure Dev OPS", "Maridu Pont"). This repairs those after decoding.
 *
 * It is deliberately conservative, because a wrong rewrite of a real word is worse than a missed name:
 *  - A candidate is one to three consecutive tokens separated only by spaces (never across punctuation).
 *  - Its letters, folded (case, accents, spaces, hyphens, a few voiced/unvoiced pairs), must be within a small
 *    edit distance of the term: 0 for short terms, 1 up to 9 letters, 2 up to 14, 3 beyond.
 *  - A fuzzy (non-exact) match needs a capitalised token, since recognizers capitalise names and an ordinary
 *    lowercase word is never rewritten. Terms under six letters must be a single token.
 *  - Terms shorter than four letters are ignored.
 * Entity-casing (entity-casing.ts) still handles exact matches of brain names; this adds the near misses.
 */

/** Company and product terms every Métis user says. */
export const BUILTIN_TERMS: readonly string[] = ['Métis', 'Mantu', 'Azure DevOps', 'LATAM']

const MIN_TERM_LETTERS = 4
const MAX_WINDOW_TOKENS = 4
const PHONETIC_PAIRS: Record<string, string> = { d: 't', b: 'p', v: 'f', g: 'k', z: 's', y: 'i', q: 'k', c: 'k' }

interface CompiledTerm {
  canonical: string
  key: string
  folded: string
  hasAccent: boolean
  tokenCount: number
  maxDistance: number
  needsCapital: boolean
}

export interface TermCorrector {
  terms: CompiledTerm[]
}

function foldLetters(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
}

function stripDiacritics(s: string): string {
  return s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
}

function hasDiacritic(s: string): boolean {
  return s.normalize('NFD') !== s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
}

function phonetic(folded: string): string {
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

function allowedDistance(length: number): number {
  if (length <= 9) return 1
  if (length <= 14) return 2
  return 3
}

function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i]
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = row
  }
  return prev[b.length]
}

export function compileTermCorrector(extraTerms: readonly string[] = []): TermCorrector {
  const indexByKey = new Map<string, number>()
  const terms: CompiledTerm[] = []
  for (const raw of [...BUILTIN_TERMS, ...extraTerms]) {
    const canonical = raw.trim()
    const folded = foldLetters(canonical)
    const key = phonetic(folded)
    if (key.length < MIN_TERM_LETTERS) continue
    const tokenCount = canonical.split(/[\s-]+/).filter(Boolean).length
    if (tokenCount > MAX_WINDOW_TOKENS) continue
    const accent = hasDiacritic(canonical)
    const existingIdx = indexByKey.get(key)
    if (existingIdx !== undefined) {
      if (accent && !terms[existingIdx].hasAccent) {
        terms[existingIdx] = { ...terms[existingIdx], canonical, hasAccent: true }
      }
      continue
    }
    indexByKey.set(key, terms.length)
    terms.push({
      canonical,
      key,
      folded,
      hasAccent: accent,
      tokenCount,
      maxDistance: key.length < 5 ? 0 : allowedDistance(key.length),
      needsCapital: /\p{Lu}/u.test(canonical)
    })
  }
  return { terms }
}

interface Token {
  text: string
  start: number
  end: number
}

function tokenize(text: string): Token[] {
  const out: Token[] = []
  for (const m of text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu)) {
    out.push({ text: m[0], start: m.index ?? 0, end: (m.index ?? 0) + m[0].length })
  }
  return out
}

/** Whether tokens i..j are joined by nothing but spaces or a single hyphen (never punctuation). */
function adjacent(text: string, tokens: Token[], i: number, j: number): boolean {
  for (let k = i; k < j; k += 1) {
    if (!/^[  -]$/.test(text.slice(tokens[k].end, tokens[k + 1].start))) return false
  }
  return true
}

/** Every token is capitalised, except a short connector strictly inside the window ("Azur e DVOps"). */
function capitalOk(window: Token[]): boolean {
  const last = window.length - 1
  return window.every((t, i) => /^\p{Lu}/u.test(t.text) || (i > 0 && i < last && t.text.length <= 2))
}

export function applyTermCorrector(corrector: TermCorrector, text: string): string {
  if (!text || corrector.terms.length === 0) return text
  const aliased = applyTokenAliases(text)
  const tokens = tokenize(aliased)
  if (tokens.length === 0) return aliased
  const edits: Array<{ start: number; end: number; to: string }> = []
  let cursor = 0
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i].start < cursor) continue
    let best: { j: number; to: string | null; distance: number } | null = null
    for (const term of corrector.terms) {
      const maxSize = Math.min(MAX_WINDOW_TOKENS, term.tokenCount + (term.key.length >= 9 ? 2 : 1))
      for (let size = Math.max(1, term.tokenCount - 1); size <= maxSize && i + size <= tokens.length; size += 1) {
        const j = i + size - 1
        if (!adjacent(aliased, tokens, i, j)) continue
        const window = tokens.slice(i, j + 1)
        const slice = aliased.slice(window[0].start, window[window.length - 1].end)
        const sliceFolded = foldLetters(slice)
        const key = phonetic(sliceFolded)
        const distance = editDistance(key, term.key, term.maxDistance)
        if (distance > term.maxDistance) continue
        // Never swallow a stray leading or trailing word (such as "a", "o", "Our") when the inner span
        // already matches the term at equal or better edit distance.
        if (size > 1) {
          const innerRight = phonetic(foldLetters(aliased.slice(window[1].start, window[size - 1].end)))
          if (editDistance(innerRight, term.key, distance) <= distance) continue
          const innerLeft = phonetic(foldLetters(aliased.slice(window[0].start, window[size - 2].end)))
          if (editDistance(innerLeft, term.key, distance) <= distance) continue
        }
        if (sliceFolded !== term.folded) {
          const relaxedMultiWord =
            window.length >= 2 &&
            distance === 1 &&
            term.key.length >= 9 &&
            window.some((t) => /^\p{Lu}/u.test(t.text))
          if (!term.needsCapital || (!capitalOk(window) && !relaxedMultiWord)) continue
          if (term.key.length < 6 && size > 1) continue
        }
        // Never strip an accent already present in the transcript when the term itself has none, unless
        // canonical casing differs (for example "Látam" still normalises to all-caps "LATAM").
        const preserveAccent =
          distance === 0 && !term.hasAccent && hasDiacritic(slice) && stripDiacritics(slice) === term.canonical
        // An already-correct span still claims its tokens, so a longer fuzzy window cannot swallow its neighbours.
        if (!best || distance < best.distance || (distance === best.distance && j > best.j)) {
          best = { j, to: slice === term.canonical || preserveAccent ? null : term.canonical, distance }
        }
      }
    }
    if (best) {
      if (best.to !== null) edits.push({ start: tokens[i].start, end: tokens[best.j].end, to: best.to })
      cursor = tokens[best.j].end
    }
  }
  if (edits.length === 0) return aliased
  let out = ''
  let at = 0
  for (const e of edits) {
    out += aliased.slice(at, e.start) + e.to
    at = e.end
  }
  return out + aliased.slice(at)
}

/** Whole-word recognizer misses. Not a fuzzy match, so an ordinary word cannot move. */
const TOKEN_ALIASES: Record<string, string> = { matus: 'Métis', pythme: 'pipeline' }

function applyTokenAliases(text: string): string {
  return text.replace(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu, (token) => TOKEN_ALIASES[foldLetters(token)] ?? token)
}
