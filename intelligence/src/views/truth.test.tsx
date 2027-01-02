import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { DashboardData } from '../types/data'
import { EmptyState } from '../components/EmptyState'
import { buildGoingCold } from '../lib/goingCold'
import { toInsights } from '../lib/coachingInsights'
import { buildMeetingConnections } from '../lib/connections'
import type { BrainDeal, BrainRead } from '../lib/brainAdapter'
import { BriefingView } from './BriefingView'
import { StatsView } from './StatsView'

vi.mock('react-router-dom', () => ({
  Link: ({ to, children, ...rest }: { to: string; children?: unknown }) => (
    <a href={to} {...rest}>
      {children as never}
    </a>
  ),
  useNavigate: () => () => {},
  useSearchParams: () => [new URLSearchParams(), () => {}]
}))

const data = {
  meta: { is_placeholder: false, note: 'fixture', generated: '2026-01-01T00:00:00.000Z', n_deals: 1 },
  deals: [
    { bid_id: 'contoso-cloud', display_name: 'Contoso Cloud', account: 'Contoso', outcome: 'open', commitments: [], claims: [], meetings: [] }
  ],
  coaching_insights: [],
  calls: [],
  account_graph: { nodes: [], edges: [] },
  account_summaries: [],
  sector_summaries: [],
  accounts: [],
  people: [],
  meetings_feed: [],
  warnings: [],
  ingest_errors: [],
  status: { meetings: 0, people: 0, accounts: 0, deals: 1, nodes: 0, edges: 0 }
} as unknown as DashboardData

describe('the dashboard says only what a meeting said', () => {
  it('builds no advice from a template', () => {
    const [insight] = toInsights([
      { name: 'Contoso Cloud', feedback: [{ note: 'Good recap at the end', meeting: 'a.md' }] } as unknown as BrainDeal
    ])
    expect(insight).not.toHaveProperty('coaching_move')
    expect(JSON.stringify(insight)).not.toContain('Bring this up')
    expect(insight.what_happened).not.toContain('a.md')
  })

  it('lends nobody the promise of another person', () => {
    const cold = buildGoingCold(
      {
        deals: [
          { name: 'Contoso Cloud', account: 'Contoso', commitments: [{ text: 'Send the budget', by: 'Alex Reed', status: 'open' }], meetings: [] }
        ],
        accounts: [{ name: 'Contoso', meetings: [] }],
        people: [{ name: 'Sam Vale', account: 'Contoso', commitments: [], meetings: [{ file: 'a.md', date: '2026-01-02', title: 'Kickoff' }] }]
      } as unknown as BrainRead,
      Date.parse('2026-06-01T00:00:00Z')
    )
    expect(cold.rail.find((r) => r.label === 'Sam Vale')?.hook).not.toContain('Send the budget')
  })

  it('shows no stand card, no model badge, and no overdue or blocked claim', () => {
    const html = renderToStaticMarkup(<BriefingView data={data} />)
    expect(html).not.toMatch(/Where do we stand|Jev|Deterministic|Overdue|Blocked/i)
  })

  it('draws the body and the action of an empty page', () => {
    const html = renderToStaticMarkup(
      <EmptyState title="Today" standfirst="" headline="Nothing yet." body="Record or import a meeting first." action={<button type="button">Update</button>} />
    )
    expect(html).toContain('Nothing yet.')
    expect(html).toContain('Record or import a meeting first.')
    expect(html).toContain('<button')
  })

  it('speaks of no outcome numbers when no deal has closed', () => {
    const html = renderToStaticMarkup(<StatsView data={data} />)
    expect(html).toContain('No closed deal yet, so there is no closing rate.')
    expect(html).not.toContain('Outcome-based numbers below')
  })

  it('lists one row per pair of meetings, with everything they share', () => {
    const meetings = [
      { file: 'a.md', date: '2026-09-01', title: 'Kickoff' },
      { file: 'b.md', date: '2026-09-10', title: 'Follow-up' }
    ]
    const rows = buildMeetingConnections({
      people: [{ slug: 'alex', name: 'Alex Reed', meetings }],
      accounts: [{ slug: 'contoso', name: 'Contoso', meetings }],
      deals: [],
      meetings_feed: []
    })
    expect(rows).toHaveLength(1)
    expect(rows[0].shared.map((s) => s.via)).toEqual(['Alex Reed', 'Contoso'])
  })
})
