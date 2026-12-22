import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { DashboardData } from '../types/data'
import { BriefingView } from './BriefingView'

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
  meta: { is_placeholder: false, note: 'fixture', generated: '2026-01-01T00:00:00.000Z', n_deals: 0 },
  deals: [],
  coaching_insights: [],
  calls: [],
  account_graph: { nodes: [], edges: [] },
  account_summaries: [],
  sector_summaries: [],
  warnings: [],
  accounts: [],
  people: [],
  meetings_feed: [],
  ingest_errors: [
    { file: 'a.md', error: 'x' },
    { file: 'b.md', error: 'x' }
  ],
  status: { meetings: 0, people: 0, accounts: 0, deals: 0, nodes: 0, edges: 0 }
} as unknown as DashboardData

describe('Today with meetings that could not be read', () => {
  it('says how many and offers a retry instead of the empty text', () => {
    const html = renderToStaticMarkup(<BriefingView data={data} />)
    expect(html).toContain('2 meetings could not be read')
    expect(html).toContain('Retry')
    expect(html).not.toContain('No people, deals, or accounts')
  })
})
