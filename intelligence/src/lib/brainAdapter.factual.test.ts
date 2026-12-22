import { describe, expect, it } from 'vitest'
import { brainToDashboard, type BrainRead } from './brainAdapter.ts'

// Invented companies only. Nothing is shown as settled unless a meeting supports it.
const deal = {
  id: 'northwind-renewal',
  name: 'Northwind renewal',
  account: 'Northwind',
  stage: '',
  outcome: 'open' as const,
  win_likelihood_band: 'good' as const,
  band_evidence: 'they liked it',
  velocity: { signal: 'no-hard-date-found' as const, evidence: '' },
  meetings: [{ file: 'm1.md', date: '2026-02-01', title: 'Call' }],
  signals: [{ kind: 'positive' as const, statement: 'Keen on phase two', quote: '', confidence: 'INFERRED' as const, meeting: 'm1.md' }],
  missed_signals: [],
  feedback: [
    { note: 'Ask about budget owner earlier', quote: 'who signs', confidence: 'INFERRED' as const, meeting: 'm1.md' },
    { note: 'Ask about budget owner earlier', quote: '', confidence: 'INFERRED' as const, meeting: 'm2.md' }
  ],
  win_likelihood_band_provenance: { state: 'extracted' }
}

const read = (patch: Partial<BrainRead> = {}): BrainRead => ({
  index: { warnings: [], ingested: { 'm1.md': { at: 1, ok: true } } },
  graph: { nodes: [{ id: 'deal:northwind-renewal', type: 'deal', label: 'Northwind renewal' }], edges: [] },
  people: [],
  accounts: [],
  deals: [deal],
  meetings: [],
  ...patch
})

describe('factual display', () => {
  it('does not show an unreviewed win likelihood as settled', () => {
    const d = brainToDashboard(read())
    expect(d.deals[0].win_likelihood_band).toBeNull()
    expect(d.deals[0].win_likelihood_band_pending).toBe('good')
    expect(d.deals[0].band_evidence).toBe('')
    expect(d.account_graph.nodes[0].win_likelihood_band).toBeUndefined()
  })

  it('shows it once verified', () => {
    const d = brainToDashboard(read({ deals: [{ ...deal, win_likelihood_band_provenance: { state: 'verified' } }] }))
    expect(d.deals[0].win_likelihood_band).toBe('good')
  })

  it('says the stage is unknown', () => {
    expect(brainToDashboard(read()).deals[0].stage).toBe('Stage unknown')
  })

  it('marks a paraphrase as not quoted, and needs every item quoted to call a group quoted evidence', () => {
    const d = brainToDashboard(read())
    expect(d.deals[0].claims[0].source.quoted).toBe(false)
    expect(d.coaching_insights[0].grounding).not.toBe('verified')
    expect(d.coaching_insights[0].sources.map((s) => s.quoted)).toEqual([true, false])
  })

  it('marks what only a keyword draft supports', () => {
    const d = brainToDashboard(read({ index: { warnings: [], ingested: {} }, unconfirmed: ['m1.md'] }))
    expect(d.deals[0].unconfirmed).toBe(true)
    expect(d.deals[0].claims[0].source.grounding).toBe('unknown')
  })

  it('keeps a drafted meeting in the feed, marked as unconfirmed', () => {
    const meeting = { source_file: 'm1.md', date: '2026-02-01', title24: 'Call', sentiment: 'good' as const, topics: [], account: null }
    const d = brainToDashboard(
      read({ index: { warnings: [], ingested: { 'm1.md': { at: 1, ok: false } } }, meetings: [meeting], unconfirmed: ['m1.md'] })
    )
    expect(d.meetings_feed.map((m) => m.unconfirmed)).toEqual([true])
  })
})
