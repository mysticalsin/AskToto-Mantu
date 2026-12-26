import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { DashboardData } from '../types/data'
import { AccountsView } from './AccountsView'
import { BriefingView } from './BriefingView'
import { CoachingView } from './CoachingView'
import { DealView } from './DealView'
import { PeopleView } from './PeopleView'

vi.mock('react-router-dom', () => ({
  Link: ({ to, children, ...rest }: { to: string; children?: unknown }) => (
    <a href={to} {...rest}>
      {children as never}
    </a>
  ),
  useNavigate: () => () => {},
  useSearchParams: () => [new URLSearchParams(), () => {}],
  MemoryRouter: ({ children }: { children?: unknown }) => <>{children as never}</>
}))

const data = {
  meta: { is_placeholder: false, note: 'fixture', generated: '2026-01-01T00:00:00.000Z', n_deals: 0 },
  deals: [],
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
  status: { meetings: 0, people: 0, accounts: 0, deals: 0, nodes: 0, edges: 0 }
} as unknown as DashboardData

describe('empty Intelligence tabs', () => {
  it('Deals is one sentence, with no subtitle and no empty card', () => {
    const html = renderToStaticMarkup(<DealView data={data} />)
    expect(html).toContain('No deals mapped yet.')
    expect(html).not.toContain('Pipeline and deal psychology')
    expect(html).not.toContain('border-amber-400/40')
  })

  it('Accounts is one sentence, with no subtitle and no empty card', () => {
    const html = renderToStaticMarkup(<AccountsView data={data} />)
    expect(html).toContain('No accounts mapped yet.')
    expect(html).not.toContain('Every mapped account')
    expect(html).not.toContain('border-amber-400/40')
  })

  it('People is one sentence, with no subtitle and no empty card', () => {
    const html = renderToStaticMarkup(<PeopleView data={data} />)
    expect(html).toContain('No people mapped yet.')
    expect(html).not.toContain('Every mapped contact')
    expect(html).not.toContain('border-amber-400/40')
  })

  it('Coaching is one sentence, with no subtitle and no empty card', () => {
    const html = renderToStaticMarkup(<CoachingView data={data} />)
    expect(html).toContain('No coaching from a transcript yet.')
    expect(html).not.toContain('What you could have said or done differently')
    expect(html).not.toContain('No sales or delivery call yet')
  })

  it('Today is one sentence, with no subtitle and no empty card', () => {
    const html = renderToStaticMarkup(<BriefingView data={data} />)
    expect(html).toContain('No people, deals, or accounts in Mantu Intelligence yet.')
    expect(html).not.toContain('What needs your attention this morning')
    expect(html).not.toContain('Click Update Intelligence')
    expect(html).not.toContain('border-amber-400/40')
  })
})
