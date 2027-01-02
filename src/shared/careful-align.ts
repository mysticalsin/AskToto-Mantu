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

/** Returns a promise when it is time to let the event loop run, else null. */
export type Breathe = () => Promise<void> | null

/** A search that needs more table cells than this is given up: the line keeps its live text. */
const MAX_LINE_CELLS = 4_000_000
/** Table cells between two looks at the clock. */
const CELLS_PER_LOOK = 100_000

/** One scratch table for every comparison: a fresh one per start position made long meetings churn memory. */
let table = new Uint16Array(4096)

/** Longest common subsequence of `words` and `codes[from, to)`, as the matched indexes into `codes`. */
function commonWords(words: Int32Array, codes: Int32Array, from: number, to: number): number[] {
  const n = words.length
  const m = to - from
  const width = m + 1
  if (table.length < (n + 1) * width) table = new Uint16Array(2 * (n + 1) * width)
  table.fill(0, n * width, (n + 1) * width)
  for (let i = n - 1; i >= 0; i--) {
    const row = i * width
    table[row + m] = 0
    for (let j = m - 1; j >= 0; j--) {
      table[row + j] =
        words[i] === codes[from + j]
          ? table[row + width + j + 1] + 1
          : Math.max(table[row + width + j], table[row + j + 1])
    }
  }
  const at: number[] = []
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (words[i] === codes[from + j]) {
      at.push(from + j)
      i++
      j++
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i++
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
 * previous line's match). Null when the careful text does not hold this line, 'too-costly' when finding out would
 * take too long. `anywhere` asks only whether the words are there, with no doubt about a jump ahead.
 */
export async function findLineWords(
  text: string,
  tokens: readonly CarefulToken[],
  range: { low: number; high: number; next: number; anywhere?: boolean },
  breathe: Breathe
): Promise<WordMatch | 'too-costly' | null> {
  const ids = new Map<string, number>()
  const words = Int32Array.from(
    carefulTokens(text).flatMap(({ norm }) => {
      if (!norm) return []
      if (!ids.has(norm)) ids.set(norm, ids.size)
      return [ids.get(norm) as number]
    })
  )
  if (words.length === 0) return null
  const length = words.length + Math.ceil(words.length / 2) + 1
  const needed = words.length >= 4 ? Math.ceil(words.length * MIN_SHARE) : words.length
  let start = Math.max(range.low, range.next - LOOKBACK_TOKENS)
  let cells = 0
  let looked = 0
  for (const reach of [NEAR_TOKENS, FAR_TOKENS]) {
    const stop = Math.min(range.high, Math.max(range.next, range.low) + reach)
    if (stop <= start) continue
    const codes = new Int32Array(Math.min(range.high, stop + length) - start)
    // Running count of the line's words, so a place that cannot hold enough of them is never compared.
    const seen = new Int32Array(codes.length + 1)
    for (let i = 0; i < codes.length; i++) {
      codes[i] = ids.get(tokens[start + i].norm) ?? -1
      seen[i + 1] = seen[i] + (codes[i] < 0 ? 0 : 1)
    }
    let best: number[] = []
    // Most words wins, then the tightest place: a stray common word earlier on must not stretch a match back.
    const tighter = (at: number[]): boolean =>
      at.length === best.length && at[at.length - 1] - at[0] < best[best.length - 1] - best[0]
    for (let s = 0; s < stop - start; s++) {
      if (best.length === words.length && s + start >= best[0] + length) break
      const to = Math.min(codes.length, s + length)
      if (codes[s] < 0 || seen[to] - seen[s] < Math.max(needed, best.length)) continue
      const size = (words.length + 1) * (to - s + 1)
      cells += size
      looked += size
      if (cells > MAX_LINE_CELLS) return best.length > 0 ? { at: best } : 'too-costly'
      if (looked >= CELLS_PER_LOOK) {
        looked = 0
        const wait = breathe()
        if (wait) await wait
      }
      const at = commonWords(words, codes, s, to).map((i) => i + start)
      if ((at.length > best.length || tighter(at)) && accepted(words.length, at, range.anywhere ? at[0] : range.next))
        best = at
    }
    if (best.length > 0) return { at: best }
    start = Math.max(start, stop)
  }
  return null
}
