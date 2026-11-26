import { describe, expect, it } from 'vitest'
import { portfolioPatterns } from './patterns'
import { call, dealStub, objection } from './testkit'

const deals = [
  dealStub({ bid_id: 'w1', outcome: 'won' }),
  dealStub({ bid_id: 'w2', outcome: 'won' }),
  dealStub({ bid_id: 'l1', outcome: 'lost' }),
  dealStub({ bid_id: 'l2', outcome: 'lost' }),
  dealStub({ bid_id: 'o1', outcome: 'open' })
]
const calls = [
  call('w1.md', '2026-01-01', { dealBid: 'w1', objections: [objection('price', 'resolved')], competitors: [{ name: 'Rivalsoft', context: 'c', position: 'evaluating', quote: 'rival q1' }] }),
  call('w2.md', '2026-01-02', { dealBid: 'w2', objections: [objection('timing', 'open')] }),
  call('l1.md', '2026-01-03', { dealBid: 'l1', objections: [objection('price', 'open')], competitors: [{ name: 'RivalSoft', context: 'c', position: 'preferred', quote: 'rival q2' }] }),
  call('l2.md', '2026-01-04', { dealBid: 'l2', objections: [objection('price', 'unclear'), objection('authority', 'open')] }),
  call('o1.md', '2026-01-05', { dealBid: 'o1', objections: [objection('price', 'open')], status: 'lean' }),
  call('x.md', '2026-01-06', { dealBid: 'o1', status: 'not_run' }),
  call('d.md', '2026-01-07', { category: 'delivery', dealBid: null, objections: [objection('price', 'open')] })
]
const accounts = [
  {
    name: 'Acme',
    win_reasons: [{ statement: 'Trusted team', quote: 'we trust your team', meeting: 'w1.md' }],
    loss_reasons: [{ statement: 'Price', quote: 'too expensive', meeting: 'l1.md' }]
  }
]

describe('portfolioPatterns', () => {
  const p = portfolioPatterns(deals, calls, accounts)

  it('counts outcomes and flags thin history instead of presenting a finding', () => {
    expect(p.outcomes).toEqual({ won: 2, lost: 2, open: 1 })
    expect(p.closed).toBe(4)
    expect(p.lowData).toBe(false)
    expect(portfolioPatterns(deals.slice(0, 2), calls, accounts).lowData).toBe(true)
    expect(portfolioPatterns([], [], [])).toMatchObject({ lowData: true, objections: [], competitors: [], analysedCalls: 0 })
  })

  it('counts only sales calls and says how many were analysed', () => {
    expect(p.totalCalls).toBe(6)
    expect(p.analysedCalls).toBe(5)
  })

  it('ranks objection categories by the lost deals that raised them, with the loss rate on closed deals only', () => {
    const price = p.objections.find((o) => o.category === 'price')!
    expect(p.objections[0].category).toBe('price')
    expect(price).toMatchObject({ deals: 4, dealsWon: 1, dealsLost: 2, dealsOpen: 1 })
    expect(price.lossRate).toBeCloseTo(2 / 3)
    expect(price.raisedInLosses.map((e) => e.meeting)).toEqual(['l1.md', 'l2.md'])
  })

  it('shows how an objection was handled in a won deal, with the quote and meeting', () => {
    const price = p.objections.find((o) => o.category === 'price')!
    expect(price.handledInWins).toHaveLength(1)
    expect(price.handledInWins[0]).toMatchObject({ response: 'answered price', resolved: 'resolved' })
    expect(price.handledInWins[0].evidence).toMatchObject({ meeting: 'w1.md', quote: 'reply on price' })
    expect(p.objections.find((o) => o.category === 'timing')!.handledInWins).toEqual([])
  })

  it('counts competitors case-insensitively with outcomes per deal', () => {
    expect(p.competitors).toHaveLength(1)
    expect(p.competitors[0]).toMatchObject({ calls: 2, deals: 2, dealsWon: 1, dealsLost: 1, positions: { evaluating: 1, preferred: 1 } })
    expect(p.competitors[0].evidence.map((e) => e.quote)).toEqual(['rival q1', 'rival q2'])
  })

  it('carries the cited win and loss reasons of the accounts', () => {
    expect(p.winReasons[0]).toMatchObject({ account: 'Acme', statement: 'Trusted team' })
    expect(p.lossReasons[0].evidence).toMatchObject({ meeting: 'l1.md', quote: 'too expensive' })
  })

  it('never includes a person in its output', () => {
    expect(JSON.stringify(p)).not.toMatch(/"(people|person|stakeholder|rep|colleague)"/i)
  })
})
