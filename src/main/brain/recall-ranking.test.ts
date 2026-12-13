import { describe, expect, it } from 'vitest'
import {
  buildTwoTierRecallBlock,
  fuseTwoPassRrf,
  recencyNudge,
  scoreRecallCandidate,
  type TwoTierRecallEntry
} from './recall-ranking'

describe('recall-ranking (two-tier brain recall upgrade)', () => {
  const FIXED_NOW = Date.parse('2026-12-09T12:00:00Z')

  it('expands bilingual FR/EN business synonyms during scoring', () => {
    const res = scoreRecallCandidate({
      textNorm: 'airbus pricing rate and renewal deadline confirmed',
      subjectNorm: 'airbus',
      rawTokens: ['airbus', 'tarif', 'renouvellement', 'echeance'],
      date: '2026-12-01',
      nowMs: FIXED_NOW
    })
    expect(res.distinctCoverage).toBe(1)
    expect(res.coverageBucket).toBe(4)
    expect(res.subjectHit).toBe(true)
    expect(res.score).toBeGreaterThan(1.5)
  })

  it('ranks candidates covering more distinct query terms ahead of single-term repetition', () => {
    const multiTerm = scoreRecallCandidate({
      textNorm: 'airbus renewal pricing approved for q1',
      subjectNorm: 'airbus',
      rawTokens: ['airbus', 'renewal', 'pricing'],
      date: '2026-10-01',
      nowMs: FIXED_NOW
    })
    const repeatedOneTerm = scoreRecallCandidate({
      textNorm: 'airbus airbus airbus airbus notes only',
      subjectNorm: 'airbus',
      rawTokens: ['airbus', 'renewal', 'pricing'],
      date: '2026-12-08',
      nowMs: FIXED_NOW
    })
    expect(multiTerm.coverageBucket).toBeGreaterThan(repeatedOneTerm.coverageBucket)
    expect(multiTerm.score).toBeGreaterThan(repeatedOneTerm.score)

    const fused = fuseTwoPassRrf([
      { id: 'repeat', ...repeatedOneTerm },
      { id: 'multi', ...multiTerm }
    ])
    expect(fused[0]?.id).toBe('multi')
  })

  it('applies a soft bounded 60-day recency nudge that breaks ties without overriding relevance', () => {
    const today = recencyNudge('2026-12-09', FIXED_NOW)
    const twoMonthsAgo = recencyNudge('2026-10-10', FIXED_NOW)
    const twoYearsAgo = recencyNudge('2024-12-09', FIXED_NOW)
    const missing = recencyNudge(undefined, FIXED_NOW)

    expect(today).toBeCloseTo(1.1, 2)
    expect(twoMonthsAgo).toBeLessThan(today)
    expect(twoYearsAgo).toBeGreaterThanOrEqual(0.9)
    expect(twoYearsAgo).toBeLessThanOrEqual(0.91)
    expect(missing).toBe(1)

    const newerTie = scoreRecallCandidate({
      textNorm: 'claire confirmed msa timeline',
      subjectNorm: 'claire',
      rawTokens: ['claire', 'msa'],
      date: '2026-12-05',
      nowMs: FIXED_NOW
    })
    const olderTie = scoreRecallCandidate({
      textNorm: 'claire confirmed msa timeline',
      subjectNorm: 'claire',
      rawTokens: ['claire', 'msa'],
      date: '2026-01-10',
      nowMs: FIXED_NOW
    })
    expect(newerTie.score).toBeGreaterThan(olderTie.score)
  })

  it('separates originals from summaries and budgets originals first with deterministic line trimming', () => {
    const entries: TwoTierRecallEntry[] = [
      { id: 's1', tier: 'summary', line: 'Mental Model [Airbus | account]: ' + 'summary detail '.repeat(40) },
      {
        id: 'o1',
        tier: 'original',
        line: '[experience] Airbus [commitment]: Send final pricing deck (2026-12-05) [call-1.md]'
      },
      {
        id: 'o2',
        tier: 'original',
        line: '[experience] Airbus [risk]: Procurement review pending legal signoff [call-2.md]'
      },
      { id: 's2', tier: 'summary', line: 'Mental Model [Claire | person]: VP Engineering sponsor' }
    ]

    const res = buildTwoTierRecallBlock(entries, { maxChars: 420 })
    expect(res.status).toBe('grounded')
    expect(res.originals.map((o) => o.id)).toEqual(['o1', 'o2'])
    expect(res.block.length).toBeLessThanOrEqual(420)
    expect(res.block).toContain('Send final pricing deck')
  })

  it('reports partial when only summaries fit and empty when nothing matches', () => {
    const partial = buildTwoTierRecallBlock(
      [{ id: 's1', tier: 'summary', line: 'Mental Model [Airbus | account]: Strategic account' }],
      { maxChars: 300 }
    )
    expect(partial.status).toBe('partial')
    expect(partial.originals).toHaveLength(0)
    expect(partial.summaries).toHaveLength(1)

    const empty = buildTwoTierRecallBlock([], { maxChars: 300 })
    expect(empty.status).toBe('empty')
    expect(empty.block).toBe('')
  })
})
