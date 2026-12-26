import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { SourcesContext } from '../components/Source'
import { shortDate } from '../lib/dates'
import { sourceIndex } from '../lib/sources'
import type { DashboardData } from '../types/data'
import { BriefingView } from './BriefingView'

vi.mock('react-router-dom', () => ({
  Link: ({ to, children, ...rest }: { to: string; children?: unknown }) => (
    <a href={to} {...rest}>
      {children as never}
    </a>
  ),
  useSearchParams: () => [new URLSearchParams(), () => {}]
}))

const data = {
  meta: { is_placeholder: false, note: 'fixture', generated: '2026-01-01T00:00:00.000Z', n_deals: 1 },
  deals: [
    {
      bid_id: 'contoso', display_name: 'Contoso cloud', account: 'Contoso', outcome: 'open', claims: [], meetingDays: ['2026-01-02'],
      meetings: [{ file: 'a.md', date: '2026-01-02', title: 'Contoso review' }],
      commitments: [{ text: 'Send the proposal', by: 'you', status: 'open', due_hint: '2026-01-05', quote: '', date: '2026-01-02', meeting: 'a.md' }]
    }
  ],
  accounts: [{ slug: 'contoso', name: 'Contoso', meetings: [{ file: 'a.md', date: '2026-01-02', title: 'Contoso review' }] }],
  people: [],
  calls: [],
  coaching_insights: [],
  account_graph: { nodes: [], edges: [] },
  account_summaries: [],
  sector_summaries: [],
  meetings_feed: [],
  warnings: [],
  ingest_errors: [],
  status: { meetings: 1, people: 0, accounts: 1, deals: 1, nodes: 0, edges: 0 }
} as unknown as DashboardData

describe('the first screen', () => {
  // As App draws it: the meeting's title comes from the index of the loaded data, not from the row.
  const html = renderToStaticMarkup(
    <SourcesContext.Provider value={sourceIndex(data)}>
      <BriefingView data={data} />
    </SourcesContext.Provider>
  )

  it('asks who to prepare for, and picks no deal by itself', () => {
    expect(html).toContain('Prepare a call')
    expect(html).toContain('placeholder="Account, person or deal"')
    expect(html).not.toContain('Before your next call')
    expect(html).not.toContain('Open deal →')
  })

  it('shows what to deal with and the promises, each with its meeting, and the rule', () => {
    expect(html).toContain('You promised: Send the proposal')
    // The year is shown once the meeting is not from this year.
    expect(html).toContain(`Contoso review, ${shortDate('2026-01-02')}`)
    expect(html).toContain('Yours (1)')
    expect(html).toContain('Theirs (0)')
    expect(html).toContain('Dated promises first, then what stands on accounts met in the last 30 days, then the rest.')
  })

  it('has none of the old blocks', () => {
    expect(html).not.toMatch(/Going cold|Needs attention|Kept rate|Questions to ask|Where do we stand/)
  })
})
