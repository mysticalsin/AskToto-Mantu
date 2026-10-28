import { describe, expect, it } from 'vitest'
import type { Category, Claim, DashboardData, Deal, DealOutcome, Stance } from '../types/data'
import { winLossThemes } from './winloss'

let n = 0
function claim(stance: Stance, category: Category, quote: string): Claim {
  n++
  return {
    claim_id: `c${n}`,
    statement: `statement ${n}`,
    category,
    stance,
    source: { file: `m${n}.md`, quote_or_paraphrase: quote, grounding: 'verified' },
    confidence: 0.9
  }
}
function deal(name: string, account: string, outcome: DealOutcome, claims: Claim[]): Deal {
  return { bid_id: name.toLowerCase().replace(/\W+/g, '-'), account, display_name: name, outcome, claims } as unknown as Deal
}
const data = (deals: Deal[]): Pick<DashboardData, 'deals'> => ({ deals })

describe('winLossThemes (only deals marked won or lost count)', () => {
  it('returns empty lists for no deals', () => {
    expect(winLossThemes(data([]))).toEqual({ won: [], lost: [], wonDeals: 0, lostDeals: 0 })
  })

  it('ignores open deals entirely', () => {
    const d = deal('Open Deal', 'Acme Test', 'open', [
      claim('positive-signal', 'pricing', 'great price'),
      claim('objection', 'pricing', 'too dear')
    ])
    expect(winLossThemes(data([d]))).toEqual({ won: [], lost: [], wonDeals: 0, lostDeals: 0 })
  })

  it('treats a missing or unknown outcome as unmarked', () => {
    const d = deal('Unmarked', 'Acme Test', undefined as unknown as DealOutcome, [claim('positive-signal', 'pricing', 'q')])
    expect(winLossThemes(data([d])).won).toEqual([])
    expect(winLossThemes(data([d])).lost).toEqual([])
  })

  it('won deals contribute only their positive signals; lost deals only their objections', () => {
    const won = deal('Acme Win', 'Acme Test', 'won', [
      claim('positive-signal', 'technical-fit', 'it integrates cleanly'),
      claim('objection', 'pricing', 'a bit dear'),
      claim('neutral-observation', 'process', 'fine')
    ])
    const lost = deal('Globex Loss', 'Globex Test', 'lost', [
      claim('objection', 'competitor', 'the rival was cheaper'),
      claim('positive-signal', 'relationship', 'liked the team')
    ])
    const r = winLossThemes(data([won, lost]))
    expect(r.won.map((t) => t.category)).toEqual(['technical-fit'])
    expect(r.lost.map((t) => t.category)).toEqual(['competitor'])
    expect(r.wonDeals).toBe(1)
    expect(r.lostDeals).toBe(1)
  })

  it('groups by category, counts distinct deals and accounts, sorts by count', () => {
    const a1 = deal('Acme One', 'Acme Test', 'won', [
      claim('positive-signal', 'pricing', 'fair price'),
      claim('positive-signal', 'pricing', 'good value')
    ])
    const a2 = deal('Acme Two', 'Acme Test', 'won', [claim('positive-signal', 'pricing', 'worth it')])
    const g1 = deal('Globex One', 'Globex Test', 'won', [
      claim('positive-signal', 'pricing', 'cheaper than before'),
      claim('positive-signal', 'relationship', 'trusted team')
    ])
    const r = winLossThemes(data([a1, a2, g1]))
    expect(r.won[0]).toMatchObject({ category: 'pricing', deals: 3, accounts: 2 })
    expect(r.won[1]).toMatchObject({ category: 'relationship', deals: 1, accounts: 1 })
    expect(r.wonDeals).toBe(3)
  })

  it('keeps at most 3 distinct short quotes per theme', () => {
    const d = deal('Acme One', 'Acme Test', 'lost', [
      claim('objection', 'pricing', 'q1'),
      claim('objection', 'pricing', 'q2'),
      claim('objection', 'pricing', 'q2'),
      claim('objection', 'pricing', 'q3'),
      claim('objection', 'pricing', 'q4'),
      claim('objection', 'pricing', 'x'.repeat(500))
    ])
    const t = winLossThemes(data([d])).lost[0]
    expect(t.quotes.length).toBe(3)
    expect(new Set(t.quotes).size).toBe(3)
    const long = winLossThemes(data([deal('Long', 'Acme Test', 'lost', [claim('objection', 'pricing', 'x'.repeat(500))])])).lost[0]
    expect(long.quotes[0].length).toBeLessThanOrEqual(161)
  })

  it('never shows anything that is not in the input', () => {
    const d = deal('Acme One', 'Acme Test', 'won', [claim('positive-signal', 'timing', 'they moved fast')])
    const r = winLossThemes(data([d]))
    expect(r.won).toHaveLength(1)
    expect(r.won[0].quotes).toEqual(['they moved fast'])
    expect(r.lost).toEqual([])
  })

  it('does not mutate its input', () => {
    const d = deal('Acme One', 'Acme Test', 'won', [claim('positive-signal', 'timing', 'q')])
    const before = JSON.stringify(d)
    winLossThemes(data([d]))
    expect(JSON.stringify(d)).toBe(before)
  })
})
