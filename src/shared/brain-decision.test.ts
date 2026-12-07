import { describe, it, expect } from 'vitest'
import { OBJECTION_CATEGORIES } from './brain-opportunity'
import {
  DECISION_CATEGORY_LABELS,
  DealDecisionResultSchema,
  DealDecisionSchema,
  latestDecisionDay,
  legacyOutcomeFor
} from './brain-decision'

const base = {
  result: 'lost',
  decided_on: '2026-03-10',
  reason_category: 'price',
  reason: 'The client chose a cheaper incumbent.',
  at: '2026-03-10T09:00:00.000Z'
}

describe('DealDecisionSchema', () => {
  it('accepts a minimal decision and defaults evidence to []', () => {
    const d = DealDecisionSchema.parse(base)
    expect(d.evidence).toEqual([])
    expect(d.opened_on).toBeUndefined()
  })

  it('accepts every result and every objection category', () => {
    for (const result of DealDecisionResultSchema.options) {
      expect(DealDecisionSchema.safeParse({ ...base, result }).success).toBe(true)
    }
    for (const reason_category of OBJECTION_CATEGORIES) {
      expect(DealDecisionSchema.safeParse({ ...base, reason_category }).success).toBe(true)
    }
    expect(DealDecisionResultSchema.options).toEqual(['won', 'lost', 'killed', 'no_bid'])
  })

  it('rejects an unknown result or category', () => {
    expect(DealDecisionSchema.safeParse({ ...base, result: 'open' }).success).toBe(false)
    expect(DealDecisionSchema.safeParse({ ...base, reason_category: 'vibes' }).success).toBe(false)
  })

  it('rejects a bad date format and an impossible date', () => {
    expect(DealDecisionSchema.safeParse({ ...base, decided_on: '10/03/2026' }).success).toBe(false)
    expect(DealDecisionSchema.safeParse({ ...base, decided_on: '2026-02-30' }).success).toBe(false)
    expect(DealDecisionSchema.safeParse({ ...base, opened_on: '2026-3-1' }).success).toBe(false)
  })

  it('rejects opened_on after decided_on, accepts equal and earlier', () => {
    expect(DealDecisionSchema.safeParse({ ...base, opened_on: '2026-03-11' }).success).toBe(false)
    expect(DealDecisionSchema.safeParse({ ...base, opened_on: '2026-03-10' }).success).toBe(true)
    expect(DealDecisionSchema.safeParse({ ...base, opened_on: '2026-01-02' }).success).toBe(true)
  })

  it('trims the reason and bounds it to 1..500 chars', () => {
    expect(DealDecisionSchema.parse({ ...base, reason: '  spaced  ' }).reason).toBe('spaced')
    expect(DealDecisionSchema.safeParse({ ...base, reason: '   ' }).success).toBe(false)
    expect(DealDecisionSchema.safeParse({ ...base, reason: 'x'.repeat(500) }).success).toBe(true)
    expect(DealDecisionSchema.safeParse({ ...base, reason: 'x'.repeat(501) }).success).toBe(false)
  })

  it('caps evidence at 20 refs', () => {
    const refs = (n: number): string[] => Array.from({ length: n }, (_, i) => `m${i}.md`)
    expect(DealDecisionSchema.safeParse({ ...base, evidence: refs(20) }).success).toBe(true)
    expect(DealDecisionSchema.safeParse({ ...base, evidence: refs(21) }).success).toBe(false)
  })
})

describe('legacyOutcomeFor', () => {
  it('maps won to won and everything else to lost', () => {
    expect(legacyOutcomeFor('won')).toBe('won')
    expect(legacyOutcomeFor('lost')).toBe('lost')
    expect(legacyOutcomeFor('killed')).toBe('lost')
    expect(legacyOutcomeFor('no_bid')).toBe('lost')
  })
})

describe('DECISION_CATEGORY_LABELS', () => {
  it('has a capitalised label for every objection category and nothing else', () => {
    expect(Object.keys(DECISION_CATEGORY_LABELS).sort()).toEqual([...OBJECTION_CATEGORIES].sort())
    for (const c of OBJECTION_CATEGORIES) expect(DECISION_CATEGORY_LABELS[c]).toMatch(/^[A-Z]/)
  })
})

describe('latestDecisionDay', () => {
  it('is the local day after the clock, so a decision dated tomorrow in another time zone still passes', () => {
    expect(latestDecisionDay(new Date(2026, 10, 5, 23, 30))).toBe('2026-11-06')
    expect(latestDecisionDay(new Date(2026, 11, 31, 8, 0))).toBe('2027-01-01')
  })
})
