import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { DashboardData, MeetingFeedRow } from '../types/data'
import { StatsView } from './StatsView'

vi.mock('react-router-dom', () => ({
  Link: ({ to, children, ...rest }: { to: string; children?: unknown }) => (
    <a href={to} {...rest}>
      {children as never}
    </a>
  )
}))

type Row = MeetingFeedRow & { wordCount?: number; note?: string; hasTranscript?: boolean }

const shell = (feed: Row[], meetings = feed.length): DashboardData =>
  ({
    meta: { is_placeholder: false, note: 'fixture', generated: '2026-01-01T00:00:00.000Z', n_deals: 0 },
    deals: [],
    coaching_insights: [],
    calls: [],
    account_graph: { nodes: [], edges: [] },
    account_summaries: [],
    sector_summaries: [],
    accounts: [],
    people: [],
    meetings_feed: feed,
    warnings: [],
    ingest_errors: [],
    status: { meetings, people: 0, accounts: 0, deals: 0, nodes: 0, edges: 0 }
  }) as DashboardData

const row = (over: Partial<Row> = {}): Row => ({
  slug: 'empty-md',
  file: 'empty.md',
  title24: 'Empty transcript',
  date: '2026-01-02',
  account: null,
  sentiment: 'mixed',
  topics: [],
  ...over
})

const render = (data: DashboardData) => renderToStaticMarkup(<StatsView data={data} />)

describe('StatsView time saved', () => {
  it('estimates no time saved: it is not something a meeting said', () => {
    const html = render(shell([row({ wordCount: 360 }), row({ slug: 'note-md', file: 'note.md', note: 'one two three' })]))
    expect(html).not.toContain('Time saved')
  })
})
