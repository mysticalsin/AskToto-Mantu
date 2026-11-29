/**
 * Text polish for a live or saved transcript line.
 *
 * The decoder is unchanged. This pass only repairs the words it already returned: a partial that lost its
 * opening, a window that repeated or reordered the previous window's tail, a spoken email, spacing around
 * a clock or a currency mark, and a lowercase line with no sentence mark. The final wins when its words
 * are an ordered prefix of a longer partial, or when the two sides share no tail. A one-word number
 * overlap drops only beside another number, or when that word is the whole next window. Spoken "at" and
 * "dot" join only for a real mail suffix whose host is not a number word. Text that already has Parakeet
 * punctuation and casing is left as it is. The pass does not move a line's own time. A them echo is
 * dropped only when the other line has no commit time, or that time is inside four seconds.
 */
import { applyTermCorrector, type TermCorrector } from './asr-term-corrector'
import { collapseRepeatedPhrase, isNonSpeechLine } from './transcript-filter'

const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu
const EMAIL_LOCAL_STOP = new Set([
  'a', 'an', 'the', 'to', 'for', 'at', 'look', 'meet', 'see', 'and', 'or', 'we', 'i', 'you', 'they', 'this',
  'that', 'it', 'on', 'in', 'of', 'is'
])
const WEEKDAY_OR_MONTH = new RegExp(
  '\\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|' +
    'january|february|march|april|june|july|august|september|october|november|december)\\b',
  'giu'
)
const QUESTION_START = /^(who|what|when|where|why|how|is|are|am|can|could|do|does|did|would|will|shall)\b/iu
/** Reordered spans, and a one-word overlap, drop only these words. An in-order pair still drops. */
const SPOKEN_NUMBER_WORD = new Set([
  'three', 'seven', 'eight', 'point', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen',
  'seventeen', 'eighteen', 'nineteen', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty',
  'ninety', 'hundred', 'thousand', 'million', 'billion'
])
/** Also counts as a neighbor. These eight are not on the drop list. */
const SPOKEN_NUMBER_NEIGHBOR = new Set([
  ...SPOKEN_NUMBER_WORD,
  'zero', 'one', 'two', 'four', 'five', 'six', 'nine', 'ten'
])
const EMAIL_TLD = new Set([
  'com', 'org', 'net', 'edu', 'gov', 'io', 'co', 'uk', 'fr', 'de', 'app', 'dev', 'ai', 'ca', 'eu', 'info',
  'biz', 'me', 'tv', 'cloud'
])
/** Same window as COMMIT_LAG_MS in careful-pass.ts. A them echo older than this is kept. */
const ECHO_WINDOW_MS = 4_000
const INITIALISM_BEFORE = /(?:^|[^\p{L}\p{N}])\p{Lu}\p{Ll}{0,2}$/u
const INITIALISM_AFTER = /^\p{Lu}\p{Ll}{0,2}\./u
const SPOKEN_EMAIL = new RegExp(
  '\\b([\\p{L}\\p{N}][\\p{L}\\p{N}._%+-]{0,62}) at ([\\p{L}\\p{N}][\\p{L}\\p{N}-]{0,62}) dot ([\\p{L}]{2,24})' +
    '(?: dot ([\\p{L}]{2,24}))?\\b',
  'giu'
)

interface WordTok {
  norm: string
  end: number
  start: number
}

export interface LineContext {
  partial: string
  boundary: string
  other: string
  /** Commit time of the other speaker's latest line, when that line carried one. */
  otherAt?: number
}

interface ContextLine {
  speaker: string
  text: string
  provisional?: boolean
  t?: number
}

export interface FinishOptions {
  partial: boolean
  speaker: 'you' | 'them'
  addTerminal: boolean
}

function wordTokens(text: string): WordTok[] {
  const out: WordTok[] = []
  for (const match of text.matchAll(WORD)) {
    const raw = match[0]
    out.push({ norm: raw.toLowerCase(), start: match.index ?? 0, end: (match.index ?? 0) + raw.length })
  }
  return out
}

/** Same spoken words. A period or capital does not make a second copy a different line. */
export function sameSpokenLine(left: string, right: string): boolean {
  const a = wordTokens(left).map((tok) => tok.norm)
  const b = wordTokens(right).map((tok) => tok.norm)
  if (a.length === 0 || a.length !== b.length) return false
  return a.every((word, index) => word === b[index])
}

function suffixPrefix(prev: string[], next: string[], max: number): number {
  const cap = Math.min(max, prev.length, next.length)
  let best = 0
  for (let n = 1; n <= cap; n += 1) {
    let same = true
    for (let i = 0; i < n; i += 1) {
      if (prev[prev.length - n + i] !== next[i]) {
        same = false
        break
      }
    }
    if (same) best = n
  }
  return best
}

function spokenNumberSpan(words: string[]): boolean {
  return words.every((word) => SPOKEN_NUMBER_WORD.has(word))
}

function digitOrSpoken(word: string): boolean {
  return /^\p{Nd}+$/u.test(word) || SPOKEN_NUMBER_NEIGHBOR.has(word)
}

/** A listed number word drops when it is the whole next window, or a neighbor is a digit or number word. */
function oneWordNumberDrop(prev: string[], next: string[]): boolean {
  const word = next[0] ?? ''
  if (!SPOKEN_NUMBER_WORD.has(word)) return false
  if (next.length < 2) return true
  const before = prev.length >= 2 ? prev[prev.length - 2] ?? '' : ''
  const after = next[1] ?? ''
  return digitOrSpoken(before) || digitOrSpoken(after)
}

function permutationOverlap(prev: string[], next: string[]): number {
  const cap = Math.min(6, prev.length, next.length)
  for (let n = cap; n >= 2; n -= 1) {
    const a = prev.slice(prev.length - n)
    const b = next.slice(0, n)
    if (!spokenNumberSpan(a) || !spokenNumberSpan(b)) continue
    const as = [...a].sort()
    const bs = [...b].sort()
    if (as.every((word, i) => word === bs[i])) return n
  }
  return 0
}

function overlapCount(prev: string[], next: string[]): number {
  const exact = suffixPrefix(prev, next, 8)
  const oneNumber = exact === 1 && oneWordNumberDrop(prev, next)
  const counted = exact >= 2 || oneNumber ? exact : 0
  return Math.max(counted, permutationOverlap(prev, next))
}

function periodJoinsInitialism(text: string, offset: number): boolean {
  return INITIALISM_BEFORE.test(text.slice(0, offset)) && INITIALISM_AFTER.test(text.slice(offset + 1))
}

/** A them echo is dropped when the you line has no time, or that time is inside four seconds. */
export function themEchoIsLive(committedAt: number | undefined): boolean {
  if (committedAt === undefined || !Number.isFinite(committedAt)) return true
  return Date.now() - committedAt <= ECHO_WINDOW_MS
}

function joinParts(left: string, right: string): string {
  return [left.trim(), right.trim()].filter(Boolean).join(' ').replace(/\s{2,}/g, ' ').trim()
}

function isPrefix(short: string[], long: string[]): boolean {
  if (short.length > long.length) return false
  for (let i = 0; i < short.length; i += 1) if (short[i] !== long[i]) return false
  return true
}

function lcs(a: string[], b: string[]): number {
  const rows = a.length + 1
  const cols = b.length + 1
  const dp: number[][] = Array.from({ length: rows }, () => Array(cols).fill(0))
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1])
    }
  }
  return dp[a.length][b.length]
}

/** Spoken "ada at contoso dot com", a tight clock, and a currency mark. Spoken number words stay words. */
export function inverseNormalize(text: string): string {
  const email = text.replace(
    SPOKEN_EMAIL,
    (full, local: string, host: string, tld: string, tld2?: string) => {
      const last = (tld2 ?? tld).toLowerCase()
      const hostNorm = host.toLowerCase()
      if (!EMAIL_TLD.has(last) || SPOKEN_NUMBER_NEIGHBOR.has(hostNorm)) return full
      if (EMAIL_LOCAL_STOP.has(local.toLowerCase()) || EMAIL_LOCAL_STOP.has(hostNorm)) return full
      const domain = tld2 ? `${tld.toLowerCase()}.${tld2.toLowerCase()}` : last
      return `${local}@${host}.${domain}`
    }
  )
  return email.replace(/(\d)\s*:\s*(\d)/g, '$1:$2').replace(/([€$£])\s+(?=\d)/g, '$1')
}

export function stitchBoundary(previous: string, next: string): { text: string; continuation: boolean } {
  const prev = wordTokens(previous)
  const nxt = wordTokens(next)
  if (prev.length === 0 || nxt.length === 0) return { text: next.trim(), continuation: false }
  const k = overlapCount(prev.map((tok) => tok.norm), nxt.map((tok) => tok.norm))
  if (k === 0) return { text: next.trim(), continuation: false }
  if (k >= nxt.length) return { text: '', continuation: true }
  const tail = next.slice(nxt[k - 1].end).replace(/^[\s,;:.!?…]+/u, '').trim()
  return { text: tail, continuation: true }
}

export function mergePartialFinal(partial: string, final: string): string {
  const p = wordTokens(partial)
  const f = wordTokens(final)
  if (p.length === 0) return final.trim()
  if (f.length === 0) return partial.trim()
  const pn = p.map((tok) => tok.norm)
  const fn = f.map((tok) => tok.norm)
  if (isPrefix(pn, fn) || isPrefix(fn, pn)) return final.trim()
  const k = overlapCount(pn, fn)
  if (k <= 0) return final.trim()
  // The overlap covers the whole partial, so the final already has those words, in its own order.
  if (k >= pn.length) return final.trim()
  const prefix = partial.slice(0, p[pn.length - k].start).trim()
  return joinParts(prefix, final.trim())
}

export function isLoopbackBleed(mic: string, loopback: string): boolean {
  const a = wordTokens(mic).map((tok) => tok.norm).slice(0, 64)
  const b = wordTokens(loopback).map((tok) => tok.norm).slice(0, 64)
  if (a.length < 4 || b.length < 4) return false
  const limit = Math.max(2, Math.floor(0.25 * Math.max(a.length, b.length)))
  if (Math.abs(a.length - b.length) > limit) return false
  // "item 0" and "item 1" share a frame. One changed number is a new line, not a mic echo.
  if (oneNumberChanged(a, b)) return false
  return lcs(a, b) / Math.max(a.length, b.length) >= 0.85
}

function oneNumberChanged(left: string[], right: string[]): boolean {
  if (left.length !== right.length || left.length === 0) return false
  let changed = 0
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] === right[i]) continue
    if (!/^\p{Nd}+$/u.test(left[i]) || !/^\p{Nd}+$/u.test(right[i])) return false
    changed += 1
    if (changed > 1) return false
  }
  return changed === 1
}

export function applyTranscriptSurface(text: string, opts: { continuation: boolean; addTerminal: boolean }): string {
  let out = text.replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/[ \t]+/g, ' ').trim()
  out = out.replace(/\s+([,.;:!?])/g, '$1')
  out = out.replace(/([,;:!?])(?=\p{L})/gu, '$1 ')
  out = out.replace(/\.(?=\p{Lu})/gu, (dot: string, offset: number, whole: string) =>
    periodJoinsInitialism(whole, offset) ? dot : '. '
  )
  const words = wordTokens(out)
  if (!opts.continuation && words.length >= 6 && /^\p{Ll}/u.test(out)) {
    out = out.replace(/^\p{Ll}/u, (ch) => ch.toUpperCase())
  }
  out = out.replace(WEEKDAY_OR_MONTH, (word, _group: string, offset: number, whole: string) => {
    const start = whole.lastIndexOf(' ', offset) + 1
    const endSpace = whole.indexOf(' ', offset)
    const end = endSpace === -1 ? whole.length : endSpace
    if (whole.slice(start, end).includes('@')) return word
    return word[0].toUpperCase() + word.slice(1).toLowerCase()
  })
  const terminal = /[.!?…]$/u.test(out)
  if (opts.addTerminal && words.length >= 6 && !terminal && !QUESTION_START.test(out)) out = `${out}.`
  return out
}

export function lineContextFrom(lines: readonly ContextLine[], speaker: string): LineContext {
  let partial = ''
  let boundary = ''
  let other = ''
  let otherAt: number | undefined
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]
    if (!line) continue
    if (!partial && line.speaker === speaker && line.provisional && line.text !== '…') partial = line.text
    if (!boundary && line.speaker === speaker && !line.provisional) boundary = line.text
    if (!other && line.speaker !== speaker && !line.provisional && line.text && line.text !== '…') {
      other = line.text
      otherAt = line.t
    }
    if (partial && boundary && other) break
  }
  return { partial, boundary, other, otherAt }
}

function mergeAndStitch(text: string, ctx: LineContext): { text: string; merged: string; continuation: boolean } {
  let merged = text.trim()
  if (!merged) return { text: '', merged: '', continuation: false }
  if (ctx.partial && ctx.partial !== '…' && ctx.partial !== merged) merged = mergePartialFinal(ctx.partial, merged)
  if (ctx.boundary) {
    const stitched = stitchBoundary(ctx.boundary, merged)
    if (stitched.continuation) return { text: stitched.text, merged, continuation: true }
  }
  return { text: merged, merged, continuation: false }
}

export function isLiveThemEcho(text: string, ctx: LineContext): boolean {
  if (!themEchoIsLive(ctx.otherAt)) return false
  const { text: stitched, merged } = mergeAndStitch(text, ctx)
  return isLoopbackBleed(ctx.other, stitched.trim() ? stitched : merged)
}

export function finishTranscriptLine(text: string, ctx: LineContext, opts: FinishOptions): string {
  const { text: stitched, continuation } = mergeAndStitch(text, ctx)
  let next = stitched
  if (!next.trim()) return ''
  if (opts.speaker === 'them' && isLoopbackBleed(ctx.other, next) && themEchoIsLive(ctx.otherAt)) return ''
  next = inverseNormalize(next)
  return applyTranscriptSurface(next, { continuation, addTerminal: opts.addTerminal && !opts.partial })
}

export function polishCommittedLine(
  text: string,
  lines: readonly ContextLine[],
  speaker: string,
  partial: boolean
): string {
  return finishTranscriptLine(text, lineContextFrom(lines, speaker), {
    partial,
    speaker: speaker === 'them' ? 'them' : 'you',
    addTerminal: true
  })
}

/** Saved careful window: same vocabulary corrector as today, then the same surface as a live final. */
export function polishSavedLine(text: string, corrector: TermCorrector): string {
  if (!text || isNonSpeechLine(text)) return ''
  const corrected = applyTermCorrector(corrector, collapseRepeatedPhrase(text))
  return finishTranscriptLine(corrected, { partial: '', boundary: '', other: '' }, {
    partial: false,
    speaker: 'you',
    addTerminal: true
  })
}

/** Consecutive careful windows keep their times. Only a repeated or reordered tail is removed. */
export function dedupeCarefulWindowTexts<T extends { text: string }>(windows: readonly T[]): T[] {
  let prev = ''
  const out: T[] = []
  for (const window of windows) {
    const stitched = stitchBoundary(prev, window.text)
    const text = stitched.continuation ? stitched.text : window.text
    if (!text.trim()) continue
    out.push({ ...window, text })
    prev = stitched.continuation ? `${prev} ${text}`.trim() : text
  }
  return out
}

export function transcriptWordErrorRate(reference: string, hypothesis: string): number {
  const tokens = (value: string): string[] =>
    value
      .toLowerCase()
      .replace(/(\p{L}|\p{N})@(?=\p{L}|\p{N})/gu, '$1\u0001')
      .replace(/(\p{L}|\p{N})\.(?=\p{L}|\p{N})/gu, '$1\u0000')
      .replace(/[^\p{L}\p{N}\u0000\u0001]+/gu, ' ')
      .replace(/\u0000/g, '.')
      .replace(/\u0001/g, '@')
      .split(/\s+/)
      .filter(Boolean)
  const ref = tokens(reference)
  const hyp = tokens(hypothesis)
  if (ref.length === 0) return hyp.length === 0 ? 0 : 1
  const rows = ref.length + 1
  const cols = hyp.length + 1
  const d: number[][] = Array.from({ length: rows }, () => Array(cols).fill(0))
  for (let i = 0; i < rows; i += 1) d[i][0] = i
  for (let j = 0; j < cols; j += 1) d[0][j] = j
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = ref[i - 1] === hyp[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
    }
  }
  return d[ref.length][hyp.length] / ref.length
}
