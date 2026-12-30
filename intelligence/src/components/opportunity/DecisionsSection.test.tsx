import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import type { DealDecisionView } from '../../types/data'
import { summarizeAccountDecisions, type DecisionDeal } from '../../lib/opportunity/decisions'
import { DecisionsSection } from './DecisionsSection'

// react-router-dom is not installed for the root test run (intelligence/ has its own node_modules), so the
// router is stubbed: Link renders a plain anchor, which is all these markup tests need.
vi.mock('react-router-dom', () => ({
  Link: ({ to, children, ...rest }: { to: string; children?: unknown }) => <a href={to} {...rest}>{children as never}</a>,
  MemoryRouter: ({ children }: { children?: unknown }) => <>{children as never}</>,
  useSearchParams: () => [new URLSearchParams(), () => {}]
}))


const decided = (over: Partial<DealDecisionView> = {}): DealDecisionView => ({
  result: 'won',
  decidedOn: '2026-03-01',
  openedOn: '2026-02-01',
  openedFrom: 'first-meeting',
  daysToDecision: 28,
  reasonCategory: 'price',
  reason: 'Best price',
  evidence: ['2026-02-10-kickoff.md'],
  ...over
})
const deal = (name: string, decision?: DealDecisionView): DecisionDeal => ({
  display_name: name,
  outcome: decision ? (decision.result === 'won' ? 'won' : 'lost') : 'open',
  decision,
  meetingDays: ['2026-02-01']
})
const render = (deals: DecisionDeal[], unavailable = false) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <DecisionsSection summary={summarizeAccountDecisions(deals)} unavailable={unavailable} today="2026-04-01" />
    </MemoryRouter>
  )

describe('DecisionsSection', () => {
  it('says plainly that nothing is recorded yet', () => {
    const html = render([deal('Open one')])
    expect(html).toContain('No decisions recorded for this customer yet. Record one in Métis: History, Intelligence, then Record decision on the deal.')
  })

  it('says when decisions cannot be read on this device', () => {
    const html = render([], true)
    expect(html).toContain('Decisions are not readable on this device yet.')
    expect(html).not.toContain('No decisions recorded')
  })

  it('shows the stat tiles, with killed counted inside lost', () => {
    const html = render([
      deal('A', decided({ result: 'won' })),
      deal('B', decided({ result: 'lost' })),
      deal('C', decided({ result: 'killed' })),
      deal('D', decided({ result: 'no_bid' }))
    ])
    for (const label of ['Decided', 'Won', 'Lost', 'No-bid', 'Median days to decision']) expect(html).toContain(label)
    expect(html).toContain('incl. 1 killed')
  })

  it('shows the median only with enough decided deals', () => {
    const few = render([deal('A', decided()), deal('B', decided())])
    expect(few).toContain('needs 3 deals with known dates (2 so far)')
    expect(render([deal('A', decided()), deal('B', decided({ daysToDecision: null }))])).toContain('(1 so far)')
    expect(render([deal('A', decided({ daysToDecision: null }))])).toContain('(0 so far)')
    const enough = render([deal('A', decided({ daysToDecision: 10 })), deal('B', decided({ daysToDecision: 20 })), deal('C', decided({ daysToDecision: 30 }))])
    expect(enough).not.toContain('needs 3 deals')
    expect(enough).toContain('20 days')
  })

  it('groups why we win and why we lose by category with deal, date and meeting refs', () => {
    const html = render([
      deal('Alpha', decided({ result: 'won', reasonCategory: 'price', reason: 'Cheapest bid' })),
      deal('Beta', decided({ result: 'lost', reasonCategory: 'timing', reason: 'Start too late', evidence: ['2026-02-20-call.md'] })),
      deal('Gamma', decided({ result: 'killed', reasonCategory: 'timing', reason: 'Budget frozen' }))
    ])
    expect(html).toContain('Why we win')
    expect(html).toContain('Why we lose')
    expect(html).toContain('Cheapest bid')
    expect(html).toContain('Start too late')
    expect(html).toContain('Budget frozen')
    expect(html).toContain('Timing')
    expect(html).toContain('Beta')
    expect(html).toContain('1 Mar')
    expect(html).not.toContain('2026-02-20-call.md')
  })

  it('uses the shared category labels, and a readable fallback for an unknown category', () => {
    const html = render([
      deal('A', decided({ result: 'lost', reasonCategory: 'authority', reason: 'No sponsor' })),
      deal('B', decided({ result: 'lost', reasonCategory: 'made_up', reason: 'Odd' }))
    ])
    expect(html).toContain('Decision maker')
    expect(html).toContain('Made up')
  })

  it('shows a smaller no-bid group only when there is one', () => {
    expect(render([deal('A', decided({ result: 'won' }))])).not.toContain('Why we no-bid')
    const html = render([deal('N', decided({ result: 'no_bid', reasonCategory: 'fit', reason: 'Out of scope' }))])
    expect(html).toContain('Why we no-bid')
    expect(html).toContain('Out of scope')
  })

  it('draws the lines for the deals', () => {
    expect(render([deal('Alpha', decided())])).toContain('aria-label="Alpha: won')
  })

  it('never uses an em dash', () => {
    expect(render([deal('A', decided())])).not.toContain('—')
  })
})
