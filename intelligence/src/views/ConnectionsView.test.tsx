import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { DashboardData } from '../types/data'
import { ConnectionsView } from './ConnectionsView'

vi.mock('react-router-dom', () => ({
  Link: ({ to, children, ...rest }: { to: string; children?: unknown }) => (
    <a href={to} {...rest}>
      {children as never}
    </a>
  )
}))

const data = {
  meta: { is_placeholder: false, note: 'fixture', generated: '2026-01-01T00:00:00.000Z', n_deals: 1 },
  deals: [
    {
      bid_id: 'acme-cloud',
      display_name: 'Acme Cloud',
      meetings: [
        { file: 'call-1.md', date: '2026-02-01', title: 'Kickoff' },
        { file: 'call-2.md', date: '2026-02-10', title: 'Pricing' }
      ]
    }
  ],
  accounts: [
    {
      slug: 'acme-corp',
      name: 'Acme Corp',
      meetings: [
        { file: 'call-1.md', date: '2026-02-01', title: 'Kickoff' },
        { file: 'call-2.md', date: '2026-02-10', title: 'Pricing' }
      ]
    }
  ],
  people: [
    {
      slug: 'ada-lovelace',
      name: 'Ada Lovelace',
      meetings: [
        { file: 'call-1.md', date: '2026-02-01', title: 'Kickoff' },
        { file: 'call-2.md', date: '2026-02-10', title: 'Pricing' }
      ]
    }
  ],
  meetings_feed: [
    {
      slug: 'call-1-md',
      file: 'call-1.md',
      title24: 'Kickoff',
      date: '2026-02-01',
      account: 'Acme Corp',
      sentiment: 'good',
      topics: ['security']
    },
    {
      slug: 'call-2-md',
      file: 'call-2.md',
      title24: 'Pricing',
      date: '2026-02-10',
      account: 'Acme Corp',
      sentiment: 'mixed',
      topics: ['security']
    }
  ],
  coaching_insights: [],
  account_graph: { nodes: [], edges: [] },
  account_summaries: [],
  sector_summaries: [],
  warnings: [],
  ingest_errors: [],
  status: { meetings: 2, people: 1, accounts: 1, deals: 1, nodes: 0, edges: 0 }
} as unknown as DashboardData

describe('ConnectionsView deep-links', () => {
  it('links account and deal connections to the exact query params AccountsView and DealView read', () => {
    const html = renderToStaticMarkup(<ConnectionsView data={data} />)
    expect(html).toContain('href="/accounts?acct=acme-corp"')
    expect(html).not.toContain('href="/accounts?account=')
    expect(html).toContain('href="/deals?bid=acme-cloud"')
    expect(html).not.toContain('href="/deals?deal=')
    expect(html).toContain('href="/people?person=ada-lovelace"')
  })

  it('passes highlight query param on meeting links so MeetingsView can locate the target meeting', () => {
    const html = renderToStaticMarkup(<ConnectionsView data={data} />)
    expect(html).toContain('href="/meetings?highlight=call-1-md"')
    expect(html).toContain('href="/meetings?highlight=call-2-md"')
  })
})
