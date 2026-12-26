import { describe, expect, it } from 'vitest'
import type { DealDecisionView } from '../../types/data'
import { summarizeAccountDecisions, type DecisionDeal } from './decisions'

const decided = (over: Partial<DealDecisionView> = {}): DealDecisionView => ({
  result: 'won',
  decidedOn: '2026-03-01',
  openedOn: '2026-02-01',
  openedFrom: 'first-meeting',
  daysToDecision: 28,
  reasonCategory: 'price',
  reason: 'Best price',
  evidence: ['m1.md'],
  ...over
})

const deal = (name: string, decision?: DealDecisionView, over: Partial<DecisionDeal> = {}): DecisionDeal => ({
  display_name: name,
  outcome: decision ? (decision.result === 'won' ? 'won' : 'lost') : 'open',
  decision,
  meetingDays: ['2026-02-01'],
  ...over
})

const withDays = (name: string, daysToDecision: number | null, result: DealDecisionView['result'] = 'won') =>
  deal(name, decided({ result, daysToDecision }))

describe('summarizeAccountDecisions counts', () => {
  it('counts each result and the open deals', () => {
    const s = summarizeAccountDecisions([
      deal('a', decided({ result: 'won' })),
      deal('b', decided({ result: 'lost' })),
      deal('c', decided({ result: 'killed' })),
      deal('d', decided({ result: 'no_bid' })),
      deal('e'),
      deal('f')
    ])
    expect(s.counts).toEqual({ won: 1, lost: 1, killed: 1, no_bid: 1, open: 2 })
    expect(s.decided).toBe(4)
  })

  it('is all zero and has no median for no deals', () => {
    const s = summarizeAccountDecisions([])
    expect(s.counts).toEqual({ won: 0, lost: 0, killed: 0, no_bid: 0, open: 0 })
    expect(s.decided).toBe(0)
    expect(s.medianDaysToDecision).toBeNull()
    expect(s.perDeal).toEqual([])
  })

  it('reads a closed deal with no sidecar record from its legacy outcome', () => {
    const legacy = deal('old', undefined, { outcome: 'lost' })
    const s = summarizeAccountDecisions([legacy])
    expect(s.counts.lost).toBe(1)
    expect(s.whyLose).toEqual([])
    expect(s.perDeal[0]).toMatchObject({ dealName: 'old', result: 'lost', decidedOn: null, daysToDecision: null })
  })
})

describe('summarizeAccountDecisions median', () => {
  it('is null with only 2 decided deals that have days', () => {
    expect(summarizeAccountDecisions([withDays('a', 10), withDays('b', 20)]).medianDaysToDecision).toBeNull()
  })

  it('is null when a third decided deal has no days', () => {
    const s = summarizeAccountDecisions([withDays('a', 10), withDays('b', 20), withDays('c', null)])
    expect(s.decided).toBe(3)
    expect(s.medianDaysToDecision).toBeNull()
  })

  it('is the middle value with 3 decided deals', () => {
    expect(summarizeAccountDecisions([withDays('a', 30), withDays('b', 10), withDays('c', 20)]).medianDaysToDecision).toBe(20)
  })

  it('is the mean of the middle two with 4 deals', () => {
    const s = summarizeAccountDecisions([withDays('a', 10), withDays('b', 20), withDays('c', 30), withDays('d', 41)])
    expect(s.medianDaysToDecision).toBe(25)
  })

  it('rounds a half day up to a whole day', () => {
    const s = summarizeAccountDecisions([withDays('a', 10), withDays('b', 20), withDays('c', 31), withDays('d', 40)])
    expect(s.medianDaysToDecision).toBe(26)
  })

  it('counts killed and no-bid deals in the median', () => {
    const s = summarizeAccountDecisions([withDays('a', 5, 'killed'), withDays('b', 7, 'no_bid'), withDays('c', 9, 'lost')])
    expect(s.medianDaysToDecision).toBe(7)
  })

  it('ignores open deals', () => {
    const s = summarizeAccountDecisions([withDays('a', 10), withDays('b', 20), deal('open')])
    expect(s.medianDaysToDecision).toBeNull()
  })
})

describe('summarizeAccountDecisions reasons', () => {
  it('groups win reasons by category, biggest group first, then by category name', () => {
    const s = summarizeAccountDecisions([
      deal('a', decided({ reasonCategory: 'trust', reason: 'ra' })),
      deal('b', decided({ reasonCategory: 'price', reason: 'rb' })),
      deal('c', decided({ reasonCategory: 'timing', reason: 'rc1' })),
      deal('d', decided({ reasonCategory: 'timing', reason: 'rc2' }))
    ])
    expect(s.whyWin.map((g) => [g.category, g.reasons.length])).toEqual([
      ['timing', 2],
      ['price', 1],
      ['trust', 1]
    ])
    expect(s.whyWin[1].reasons[0]).toEqual({ dealName: 'b', reason: 'rb', evidence: ['m1.md'], decidedOn: '2026-03-01' })
  })

  it('puts killed deals with lost in whyLose and keeps no-bid apart', () => {
    const s = summarizeAccountDecisions([
      deal('lost', decided({ result: 'lost', reasonCategory: 'competitor' })),
      deal('killed', decided({ result: 'killed', reasonCategory: 'competitor' })),
      deal('nobid', decided({ result: 'no_bid', reasonCategory: 'timing' })),
      deal('won', decided({ result: 'won' }))
    ])
    expect(s.whyLose).toHaveLength(1)
    expect(s.whyLose[0].category).toBe('competitor')
    expect(s.whyLose[0].reasons.map((r) => r.dealName).sort()).toEqual(['killed', 'lost'])
    expect(s.noBid.map((g) => g.category)).toEqual(['timing'])
    expect(s.whyWin.flatMap((g) => g.reasons.map((r) => r.dealName))).toEqual(['won'])
  })
})

describe('summarizeAccountDecisions perDeal', () => {
  it('lists decided deals newest decision first, then open deals by latest meeting first', () => {
    const s = summarizeAccountDecisions([
      deal('open-old', undefined, { meetingDays: ['2026-01-05'] }),
      deal('d-early', decided({ decidedOn: '2026-02-10' })),
      deal('open-new', undefined, { meetingDays: ['2026-01-02', '2026-04-01'] }),
      deal('d-late', decided({ decidedOn: '2026-05-10', result: 'lost' }))
    ])
    expect(s.perDeal.map((p) => p.dealName)).toEqual(['d-late', 'd-early', 'open-new', 'open-old'])
    expect(s.perDeal[0]).toEqual({
      dealName: 'd-late',
      result: 'lost',
      openedOn: '2026-02-01',
      decidedOn: '2026-05-10',
      daysToDecision: 28,
      meetingDays: ['2026-02-01']
    })
    expect(s.perDeal[2]).toMatchObject({ result: 'open', openedOn: null, decidedOn: null, daysToDecision: null })
  })
})

describe('summarizeAccountDecisions datedDecisions', () => {
  it('counts the decided deals whose time to decision is known', () => {
    const s = summarizeAccountDecisions([
      withDays('a', 10),
      withDays('b', null, 'killed'),
      withDays('c', 0, 'no_bid'),
      deal('open one')
    ])
    expect(s.datedDecisions).toBe(2)
  })
})
