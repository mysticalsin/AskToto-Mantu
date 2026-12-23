import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { DashboardData } from '../types/data'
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

const meeting = (state: 'waiting' | 'failed') => ({ file: `${state}.md`, title: 'Call', date: '2026-02-01', attendees: [], state })
const today = (patch: Record<string, unknown>) =>
  renderToStaticMarkup(<BriefingView data={{ ...data, ingest_errors: [], ...patch } as DashboardData} />)

describe('Today with meetings that are not read', () => {
  it('says how many could not be read and offers a retry instead of the empty text', () => {
    const html = today({ unread_meetings: [meeting('failed'), meeting('failed')], ai_ready: true })
    expect(html).toContain('2 meetings could not be read')
    expect(html).toContain('Retry')
    expect(html).not.toContain('No people, deals, or accounts')
    expect(html).not.toMatch(/role="status"[^>]*>(?:(?!<\/span>).)*<button/)
  })

  it('does not call a waiting meeting a failure', () => {
    const html = today({ unread_meetings: [meeting('waiting')], ai_ready: true })
    expect(html).toContain('1 meeting waiting to be read')
    expect(html).not.toContain('could not be read')
    expect(html).not.toContain('Retry')
  })

  it('says to connect an AI when none is set up', () => {
    const html = today({ unread_meetings: [meeting('waiting')], ai_ready: false })
    expect(html).toContain('Connect an AI to read them')
    expect(html).not.toContain('Retry')
  })
})

describe('a backlog longer than the list', () => {
  const backlog = { unread_meetings: [meeting('waiting')], unread_total: { waiting: 300, failed: 0 }, ai_ready: true }

  it('counts every unread meeting, not only the listed ones', () => {
    expect(today(backlog)).toContain('300 meetings waiting to be read')
  })

  it('never says all meetings are read while some wait', () => {
    const html = renderToStaticMarkup(<StatsView data={{ ...data, ingest_errors: [], ...backlog } as DashboardData} />)
    expect(html).not.toContain('read without a problem')
    expect(html).toContain('300 meetings not read yet')
  })
})
