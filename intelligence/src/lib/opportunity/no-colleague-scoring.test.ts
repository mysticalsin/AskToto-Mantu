import { describe, expect, it } from 'vitest'
import { buildBrief } from './briefing'
import { buildCoaching } from './coaching'
import { assessDeal } from './dealRisk'
import { deliveryHealth } from './deliveryHealth'
import { portfolioPatterns } from './patterns'
import { call, commitment, dealStub, moment, objection } from './testkit'

/**
 * D5: coaching is about the signed-in user's own conduct. No performance scoring or ranking of named colleagues or
 * third parties. Run every analytic over calls full of named people and prove no output is keyed, grouped, scored
 * or ordered by a person.
 */
const NAMES = ['Dana Example', 'Marc Sample', 'Priya Test']
const calls = [
  call('a.md', '2026-02-01', {
    title: 'Call with Dana Example',
    objections: [objection('price', 'open', 'Dana Example says it is too dear')],
    decision: { decision_makers: [{ role: 'CFO', stance: 'blocker', quote: 'Marc Sample will not sign' }], criteria: [], timeline: null, budget: null, pain: null, metrics: null },
    moments: [moment('listening', 'I talked over Priya Test')],
    delivery: [{ kind: 'escalation', direction: 'negative', statement: 'Escalated by Marc Sample', quote: 'Marc Sample escalated' }]
  }),
  call('b.md', '2026-02-02', { category: 'delivery', dealBid: null, delivery: [{ kind: 'praise', direction: 'positive', statement: 'Happy', quote: 'Priya Test is happy' }] }),
  call('c.md', '2026-02-03'),
  call('d.md', '2026-02-04')
]
const deal = dealStub({ meetings: [{ file: 'a.md', date: '2026-02-01', title: '' }], commitments: [commitment({ by: 'Dana Example' })] })

const outputs = (): Record<string, unknown> => ({
  coaching: buildCoaching(calls),
  risk: assessDeal(deal, calls, Date.parse('2026-03-01')),
  patterns: portfolioPatterns([deal], calls, []),
  delivery: deliveryHealth('acme', calls),
  brief: buildBrief(deal, calls, [{ name: 'Dana Example', role: 'COO' }])
})

const keys = (v: unknown, out = new Set<string>()): Set<string> => {
  if (Array.isArray(v)) v.forEach((x) => keys(x, out))
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.add(k); keys(x, out) }
  return out
}

describe('no scoring or ranking of colleagues or third parties (D5)', () => {
  it('no output key is a person name, and none is a per-person score, rank or rating', () => {
    for (const [name, out] of Object.entries(outputs())) {
      const ks = [...keys(out)]
      for (const n of NAMES) expect(ks, `${name} keyed by ${n}`).not.toContain(n)
      expect(ks.filter((k) => /rank|rating|leaderboard|performance|reliab/i.test(k)), name).toEqual([])
    }
  })

  it('person names only ever appear inside evidence quotes, titles and the plain contacts list', () => {
    const { coaching, risk, patterns, delivery } = outputs()
    const strip = (o: unknown): string => JSON.stringify(o, (k, v) => (['quote', 'title', 'context', 'statement', 'evidence', 'text', 'by'].includes(k) ? undefined : v))
    for (const n of NAMES) {
      expect(strip(coaching)).not.toContain(n)
      expect(strip(risk)).not.toContain(n)
      expect(strip(patterns)).not.toContain(n)
      expect(strip(delivery)).not.toContain(n)
    }
  })

  it('the brief lists contacts by name and role only, with no stance or judgement attached', () => {
    const brief = buildBrief(deal, calls, [{ name: 'Dana Example', role: 'COO' }])
    expect(brief.contacts).toEqual([{ name: 'Dana Example', role: 'COO' }])
    // stakeholder stance is keyed by ROLE, never by a person
    expect(brief.roles.map((r) => Object.keys(r).sort())).toEqual([['evidence', 'role', 'stance']])
  })

  it('coaching moments come from the user only: the model has no field for another person', () => {
    const model = buildCoaching(calls)
    const row = model.themes[0].moments[0]
    expect(Object.keys(row).sort()).toEqual(['betterAlternative', 'context', 'evidence', 'moment', 'theme', 'whatHappened', 'why'])
  })

  it('orders deals and calls by evidence and date, never by who was on the call', () => {
    const m = buildCoaching([...calls].reverse())
    expect(m.talkRatio.map((p) => p.file)).toEqual(['a.md', 'b.md', 'c.md', 'd.md'])
  })
})
