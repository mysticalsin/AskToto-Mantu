import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { DashboardData } from '../types/data'
import { NavBar } from '../components/NavBar'
import { Trend } from '../components/opportunity/Trend'
import { Sparkline } from '../components/charts'
import { AccountsView } from './AccountsView'
import { PromiseList } from './BriefingView'
import { CoachingView } from './CoachingView'
import { DealView } from './DealView'
import { MeetingsView } from './MeetingsView'
import { StatsView } from './StatsView'

vi.mock('react-router-dom', () => ({
  Link: ({ to, children, ...rest }: { to: string; children?: unknown }) => (
    <a href={to} {...rest}>
      {children as never}
    </a>
  ),
  NavLink: ({ to, children }: { to: string; children?: unknown }) => <a href={to}>{children as never}</a>,
  useNavigate: () => () => {},
  useLocation: () => ({ pathname: '/', search: '', state: null }),
  useSearchParams: () => [new URLSearchParams(), () => {}]
}))

const day = (n: number): string => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString().slice(0, 10)
const many = <T,>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i))

const data = {
  meta: { is_placeholder: false, note: 'fixture', generated: '2026-01-01T00:00:00.000Z', n_deals: 1 },
  deals: [
    { bid_id: 'contoso', display_name: 'Contoso cloud', account: 'Contoso', stage: 'proposal', outcome: 'open', claims: [], call_grades: [],
      meetingDays: [day(1)], meetings: [],
      commitments: [{ text: 'x', by: 'them', status: 'broken', date: day(1), meeting: 'a.md', quote: '', due_hint: '' }] }
  ],
  accounts: [{ slug: 'contoso', name: 'Contoso', sector: 'retail', strategic: false, meetings: [], win_reasons: [], loss_reasons: [] }],
  people: [],
  calls: many(30, (i) => ({ file: `c${i}.md`, date: day(i), title: `Call ${i}`, account: 'Other', dealBid: null, category: 'sales', status: 'complete',
    omitted: [], objections: [], competitors: [], signals: [], nextSteps: [], moments: [], delivery: [], decision: null, metrics: null })),
  coaching_insights: [],
  account_graph: { nodes: [], edges: [] },
  account_summaries: [],
  sector_summaries: [],
  meetings_feed: many(120, (i) => ({ slug: `m${i}-md`, title24: `Meeting ${i}`, date: day(i), account: i === 0 ? 'Fabrikam' : 'Contoso', topics: ['budget'], sentiment: 'good', hasTranscript: true })),
  warnings: [],
  ingest_errors: [],
  status: { meetings: 120, people: 0, accounts: 1, deals: 1, nodes: 0, edges: 0 }
} as unknown as DashboardData

describe('searchable lists and five tabs', () => {
  it('has five tabs, and Relationships and Numbers under More', () => {
    vi.stubGlobal('window', {})
    const html = renderToStaticMarkup(<NavBar status={null} refreshStatus={async () => null} />)
    const order = ['Today', 'Deals', 'Accounts', 'Meetings', 'Coaching', 'More', 'Relationships', 'Numbers'].map((label) => html.indexOf(`>${label}<`))
    expect(order.every((at, i) => at > -1 && (i === 0 || at > order[i - 1]))).toBe(true)
    expect(html).not.toMatch(/Connections|>People<|>Stats<|embed/i)
    vi.unstubAllGlobals()
  })

  it('lists deals with a search box and a reason in words, not a mark', () => {
    const html = renderToStaticMarkup(<DealView data={data} />)
    expect(html).toContain('aria-label="Search deals"')
    expect(html).toContain('1 promise not kept')
    expect(html).not.toContain('>!<')
  })

  it('lists accounts with a search box and a People filter', () => {
    const html = renderToStaticMarkup(<AccountsView data={data} />)
    expect(html).toContain('aria-label="Search accounts"')
    expect(html).toContain('href="/people"')
  })

  it('draws fifty meetings and offers fifty more', () => {
    const html = renderToStaticMarkup(<MeetingsView data={data} />)
    expect(html.match(/meeting-row/g)).toHaveLength(50)
    expect(html).toContain('Show 50 more')
    // Offered because the feed names two accounts; a choice of one would be no filter.
    expect(html).toContain('All accounts')
  })

  it('draws fifty of many older promises and offers fifty more', () => {
    const items = many(250, (i) => ({ key: `p${i}`, text: `Promise ${i}`, who: '', owner: 'Contoso', days: 90, said: '', meeting: 'a.md', date: '2025-01-02', quote: '', due: '', old: true }))
    const html = renderToStaticMarkup(<PromiseList items={items} />)
    expect(html.match(/<li/g)).toHaveLength(50)
    expect(html).toContain('Show 50 more')
  })

  it('keeps call by call closed, twenty at a time', () => {
    const html = renderToStaticMarkup(<CoachingView data={data} />)
    expect(html.match(/aria-expanded="false"/g)?.length).toBe(20)
    expect(html).not.toContain('aria-expanded="true"')
    expect(html).toContain('Show 10 more')
  })

  it('draws at most thirty points in a trend', () => {
    const points = many(200, (i) => ({ file: `call-${i}.md`, date: day(i), title: `Call ${i}`, value: i % 7 }))
    const html = renderToStaticMarkup(<Trend title="Questions you asked" points={points} format={String} />)
    expect(html.match(/<circle/g)).toHaveLength(30)
  })

  it('draws no dot per meeting once there are too many to tell apart', () => {
    const series = (n: number) => many(n, (i) => ({ date: day(i), score: (i % 3) - 1 }))
    expect(renderToStaticMarkup(<Sparkline series={series(20)} />).match(/<circle/g)).toHaveLength(20)
    expect(renderToStaticMarkup(<Sparkline series={series(500)} />)).not.toContain('<circle')
  })

  it('shows no internal counter in Numbers', () => {
    const html = renderToStaticMarkup(<StatsView data={data} />)
    expect(html).not.toMatch(/Claims|Graph nodes|Recurring patterns|Time saved/)
  })
})
