/**
 * Finds, by the words themselves, which careful-pass text each live line already holds. A live line's `t` is when it
 * was written, which on a slow computer can be seconds or minutes after its audio, so time alone cannot say which
 * window a line belongs to. Both passes hear the same audio in the same order, so the search only moves forward.
 */

export interface CarefulToken {
  raw: string
  norm: string
}

export interface WordMatch {
  /** Indexes into the careful tokens, ascending. */
  at: number[]
}

/** How long after its audio a line may still be written (a long backlog is decoded after Stop). */
export const MAX_WRITE_LAG_MS = 30 * 60_000
const NEAR_TOKENS = 300
const FAR_TOKENS = 2000
/** A short line is only trusted close after the previous match: a few common words can be found anywhere. */
const SHORT_LINE_REACH = 12
const LOOKBACK_TOKENS = 6
/** Share of a longer line's words that must be found, in order. */
const MIN_SHARE = 0.6
/** A jump past speech the live pass did not place needs much stronger evidence than the next words do. */
const JUMP_TOKENS = 40
const JUMP_MIN_WORDS = 6
const JUMP_MIN_SHARE = 0.75

export function carefulTokens(text: string): CarefulToken[] {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((raw) => ({
      raw,
      norm: raw
        .normalize('NFKD')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]/gu, '')
    }))
}

/** Longest common subsequence of `words` and `tokens[from, to)`, as the matched token indexes. */
function commonWords(words: readonly string[], tokens: readonly CarefulToken[], from: number, to: number): number[] {
  const n = words.length
  const m = to - from
  const table = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i][j] =
        words[i] === tokens[from + j].norm ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }
  const at: number[] = []
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (words[i] === tokens[from + j].norm) {
      at.push(from + j)
      i++
      j++
    } else if (table[i + 1][j] >= table[i][j + 1]) i++
    else j++
  }
  return at
}

function accepted(words: number, at: readonly number[], next: number): boolean {
  const jump = at.length > 0 && at[0] >= next + JUMP_TOKENS
  if (words >= 4) {
    if (jump && words < JUMP_MIN_WORDS) return false
    return at.length >= Math.ceil(words * (jump ? JUMP_MIN_SHARE : MIN_SHARE))
  }
  return at.length === words && at[0] < next + SHORT_LINE_REACH && at[at.length - 1] - at[0] === words - 1
}

/**
 * The best place for one line's words in `tokens[low, high)`, searching forward from `next` (the token after the
 * previous line's match). Null when the careful text does not hold this line.
 */
export function findLineWords(
  text: string,
  tokens: readonly CarefulToken[],
  range: { low: number; high: number; next: number }
): WordMatch | null {
  const words = carefulTokens(text)
    .map((token) => token.norm)
    .filter(Boolean)
  if (words.length === 0) return null
  const wanted = new Set(words)
  const length = words.length + Math.ceil(words.length / 2) + 1
  let start = Math.max(range.low, range.next - LOOKBACK_TOKENS)
  for (const reach of [NEAR_TOKENS, FAR_TOKENS]) {
    const stop = Math.min(range.high, Math.max(range.next, range.low) + reach)
    let best: number[] = []
    // Most words wins, then the tightest place: a stray common word earlier on must not stretch a match back.
    const tighter = (at: number[]): boolean =>
      at.length === best.length && at[at.length - 1] - at[0] < best[best.length - 1] - best[0]
    for (let s = start; s < stop; s++) {
      if (best.length === words.length && s >= best[0] + length) break
      if (!wanted.has(tokens[s].norm)) continue
      const at = commonWords(words, tokens, s, Math.min(range.high, s + length))
      if ((at.length > best.length || tighter(at)) && accepted(words.length, at, range.next)) best = at
    }
    if (best.length > 0) return { at: best }
    start = Math.max(start, stop)
  }
  return null
}
