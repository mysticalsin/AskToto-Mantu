import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { DashboardData, MeetingFeedRow } from '../types/data'
import { MeetingsView } from './MeetingsView'

vi.mock('react-router-dom', () => ({
  Link: ({ to, children, ...rest }: { to: string; children?: unknown }) => (
    <a href={to} {...rest}>
      {children as never}
    </a>
  ),
  useLocation: () => ({ pathname: '/meetings', search: '', state: null }),
  useSearchParams: () => [new URLSearchParams(), () => {}]
}))

type Row = MeetingFeedRow & { wordCount?: number; note?: string; hasTranscript?: boolean }

const shell = (feed: Row[]): DashboardData => ({
  meta: { is_placeholder: false, note: 'fixture', generated: '2026-01-01T00:00:00.000Z', n_deals: 0 },
  deals: [],
  coaching_insights: [],
  account_graph: { nodes: [], edges: [] },
  account_summaries: [],
  sector_summaries: [],
  accounts: [],
  people: [],
  meetings_feed: feed,
  warnings: [],
  ingest_errors: [],
  status: { meetings: feed.length, people: 0, accounts: 0, deals: 0, nodes: 0, edges: 0 }
})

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

const render = (feed: Row[]) => renderToStaticMarkup(<MeetingsView data={shell(feed)} />)

describe('MeetingsView empty cadence', () => {
  it('renders the empty sentence and no chart when every meeting is content-free', () => {
    const html = render([row()])
    expect(html).toContain('No meeting with a transcript or a note yet.')
    expect(html).not.toContain('<svg')
    expect(html).not.toContain('Meeting cadence')
    expect(html).not.toContain('Every ingested meeting')
    expect(html).not.toContain('Empty transcript')
  })

  it('renders the empty sentence and no chart when the feed itself is empty', () => {
    const html = render([])
    expect(html).toContain('No meeting with a transcript or a note yet.')
    expect(html).not.toContain('<svg')
    expect(html).not.toContain('Meeting cadence')
  })

  it('charts a meeting that has a transcript and skips a content-free title', () => {
    const html = render([
      row(),
      row({
        slug: 'roadmap-md',
        file: 'roadmap.md',
        title24: 'Roadmap review',
        hasTranscript: true
      })
    ])
    expect(html).toContain('<svg')
    expect(html).toContain('Roadmap review')
    expect(html).toContain('1 total')
    expect(html).not.toContain('Every ingested meeting')
    expect(html).not.toContain('Empty transcript')
  })

  it('keeps real extracted meetings with topics or account visible via meetingSignal', async () => {
    const { meetingSignal, meetingHasContent } = await import('../lib/meetingContent')
    const signal = meetingSignal(
      {
        people: [{ name: 'Claire Moreau' }],
        topics: ['SOC2 compliance'],
        account: { name: 'Acme Energy' }
      },
      [],
      false
    )
    expect(signal.hasTranscript).toBe(true)
    expect(meetingHasContent({ slug: 'acme-md', file: 'acme.md', ...signal })).toBe(true)
  })
})
