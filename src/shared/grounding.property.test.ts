import fc from 'fast-check'
import { describe, it } from 'vitest'
import { alignQuote, type AlignMatch } from './grounding'

/** Fixed so a CI failure reprints the same counterexample. Logged once per property. */
const SEED = 20261129

function foldCase(s: string): string {
  return s.normalize('NFKC').toLowerCase()
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function tokenizeWords(s: string): { tok: string; start: number; end: number }[] {
  const out: { tok: string; start: number; end: number }[] = []
  const re = /[\p{L}\p{N}]+|[%€$£]/gu
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) out.push({ tok: m[0], start: m.index, end: m.index + m[0].length })
  return out
}

function referenceLcsLen(a: string[], b: string[], from: number, to: number): number {
  const n = to - from
  let prev = new Array<number>(n + 1).fill(0)
  let cur = new Array<number>(n + 1).fill(0)
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= n; j++) {
      cur[j] = a[i - 1] === b[from + j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1])
    }
    const spent = prev
    prev = cur
    cur = spent
  }
  return prev[n]
}

/** Unpruned, unbatched reference specification of alignQuote. */
function referenceAlignQuote(quote: string, transcript: string, threshold = 0.85): AlignMatch | null {
  const q = foldCase(quote).trim()
  const t = foldCase(transcript)
  if (!q) return null
  const words = q.split(/\s+/).filter(Boolean)
  if (words.length > 0) {
    const exact = new RegExp(words.map(escapeRegex).join('\\s+')).exec(t)
    if (exact) return { start: exact.index, end: exact.index + exact[0].length, score: 1 }
  }
  const queryTokens = tokenizeWords(q).map((x) => x.tok)
  const transcriptTokens = tokenizeWords(t)
  if (queryTokens.length === 0 || transcriptTokens.length === 0) return null
  const qLen = queryTokens.length
  const tLen = transcriptTokens.length
  const transcriptWords = transcriptTokens.map((x) => x.tok)
  const slack = Math.max(2, Math.ceil(qLen * 0.3))
  let best: AlignMatch | null = null
  scan: for (let start = 0; start < tLen; start++) {
    const maxLen = Math.min(qLen + slack, tLen - start)
    for (let len = Math.min(qLen, maxLen); len <= maxLen; len++) {
      const overlap = referenceLcsLen(queryTokens, transcriptWords, start, start + len)
      const score = overlap / Math.max(qLen, len)
      if (!best || score > best.score) {
        best = { start: transcriptTokens[start].start, end: transcriptTokens[start + len - 1].end, score }
        if (score >= 1) break scan
      }
    }
  }
  if (!best || best.score < threshold) return null
  return best
}

const VOCAB = ['the', 'deal', 'will', 'close', 'by', 'friday', 'uh', 'churn', '15%', '300k', 'eur', 'team'] as const

describe('alignQuote equivalence property', () => {
  it('matches the unpruned reference LCS specification identically across random inputs', () => {
    console.log(`fast-check alignQuote seed=${SEED} numRuns=500`)
    const token = fc.constantFrom(...VOCAB)
    const phrase = fc.array(token, { minLength: 1, maxLength: 10 }).map((ws) => ws.join(' '))
    const transcript = fc.array(token, { minLength: 1, maxLength: 32 }).map((ws) => ws.join(' '))
    const threshold = fc.constantFrom(0.2, 0.5, 0.7, 0.85, 0.95, 1)
    fc.assert(
      fc.property(phrase, transcript, threshold, (q, t, thr) => {
        const got = alignQuote(q, t, thr)
        const want = referenceAlignQuote(q, t, thr)
        if (got === null || want === null) return got === want
        return got.start === want.start && got.end === want.end && got.score === want.score
      }),
      { numRuns: 500, seed: SEED }
    )
  })
})
