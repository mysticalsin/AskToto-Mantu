import { describe, expect, it } from 'vitest'
import { brainToDashboard, type BrainRead } from '../brainAdapter'
import { adaptCalls, evidenceOf, type BrainMeetingLike } from './adapt'
import { isAnalysed } from './types'

const opp = {
  run: { status: 'lean' as const, tier: 'lean' as const, windows_run: 1, windows_total: 1, omitted: ['competitors', 'decision_process'] },
  objections: [{ objection: 'Too dear', category: 'price', quote: 'too dear', response: '', response_quote: '', resolved: 'open' as const }],
  competitors: [],
  signals: [],
  decision_process: null,
  next_steps: [],
  do_differently: [],
  delivery_health: []
}
const m = (file: string, category: string | undefined, extra: Partial<BrainMeetingLike> = {}): BrainMeetingLike => ({
  source_file: file,
  date: '2026-02-03T10:00:00Z',
  title24: file,
  account: { name: 'Acme' },
  call_type: category ? { category } : undefined,
  ...extra
})

describe('adaptCalls', () => {
  const calls = adaptCalls(
    [
      m('sales.md', 'sales', { opportunity: opp, call_metrics: undefined }),
      m('delivery.md', 'delivery'),
      m('interview.md', 'recruiting', { opportunity: opp }),
      m('standup.md', 'internal', { opportunity: opp }),
      m('legacy.md', undefined),
      m('personal.md', 'personal')
    ],
    new Map([['sales.md', 'acme-core']])
  )

  it('keeps only sales and delivery calls: recruiting, internal, personal and untyped never enter', () => {
    expect(calls.map((c) => c.file).sort()).toEqual(['delivery.md', 'sales.md'])
  })

  it('maps the run record, the deal join and the date', () => {
    const sales = calls.find((c) => c.file === 'sales.md')!
    expect(sales).toMatchObject({ status: 'lean', tier: 'lean', omitted: ['competitors', 'decision_process'], dealBid: 'acme-core', date: '2026-02-03', category: 'sales' })
    expect(isAnalysed(sales)).toBe(true)
    expect(sales.objections).toHaveLength(1)
  })

  it('marks a call without the focused pass as not_run, never as analysed', () => {
    const d = calls.find((c) => c.file === 'delivery.md')!
    expect(d).toMatchObject({ status: 'not_run', tier: null, dealBid: null, metrics: null, objections: [] })
    expect(isAnalysed(d)).toBe(false)
  })

  it('evidenceOf carries the meeting, date, title and verbatim quote', () => {
    expect(evidenceOf({ file: 'a.md', date: '2026-01-01', title: 'A' }, 'hello')).toEqual({ meeting: 'a.md', date: '2026-01-01', title: 'A', quote: 'hello' })
  })

  it('tolerates a partly written block', () => {
    const c = adaptCalls([m('x.md', 'sales', { opportunity: { run: { status: 'failed', tier: 'full', windows_run: 0, windows_total: 1, omitted: [] } } as never })], new Map())
    expect(c[0]).toMatchObject({ status: 'failed', objections: [], moments: [], delivery: [] })
  })
})

describe('brainToDashboard carries the calls', () => {
  const brain: BrainRead = {
    index: { warnings: [], ingested: { 'sales.md': { at: 1, ok: true }, 'pending.md': { at: 2, ok: false } } },
    graph: { nodes: [], edges: [] },
    people: [],
    accounts: [],
    deals: [
      {
        name: 'Acme Core', account: 'Acme', stage: '', outcome: 'open', win_likelihood_band: null, band_evidence: '',
        velocity: { signal: 'no-hard-date-found', evidence: '' }, meetings: [{ file: 'sales.md', date: '2026-02-03', title: 'x' }],
        signals: [], missed_signals: [], feedback: []
      }
    ],
    meetings: [
      { source_file: 'sales.md', date: '2026-02-03', title24: 'Acme call', sentiment: 'good', topics: [], account: { name: 'Acme' }, call_type: { category: 'sales' }, opportunity: opp },
      { source_file: 'pending.md', date: '2026-02-04', title24: 'Pending', sentiment: 'good', topics: [], account: { name: 'Acme' }, call_type: { category: 'sales' }, opportunity: opp }
    ]
  }

  it('exposes only successfully indexed calls, joined to their deal', () => {
    const d = brainToDashboard(brain)
    expect(d.calls?.map((c) => c.file)).toEqual(['sales.md'])
    expect(d.calls?.[0].dealBid).toBe('acme-core')
  })

  it('an old brain without any opportunity data yields not_run calls and no failure', () => {
    const old = { ...brain, meetings: [{ ...brain.meetings![0], opportunity: undefined, call_metrics: undefined }] }
    expect(brainToDashboard(old).calls?.[0].status).toBe('not_run')
  })
})
