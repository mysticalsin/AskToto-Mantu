import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { DashboardData } from '../types/data'
import { brainToDashboard } from '../lib/brainAdapter'
import { DealView } from './DealView'
import { MeetingsView } from './MeetingsView'

vi.mock('react-router-dom', () => ({
  Link: ({ to, children, ...rest }: { to: string; children?: unknown }) => (
    <a href={to} {...rest}>
      {children as never}
    </a>
  ),
  useSearchParams: () => [new URLSearchParams('deal=d'), () => {}],
  useLocation: () => ({ pathname: '/', search: '', state: null })
}))

const data: DashboardData = brainToDashboard({
  index: { warnings: [], ingested: { 'call.md': { at: 1, ok: true } } },
  graph: { nodes: [], edges: [] },
  people: [],
  accounts: [],
  deals: [
    {
      id: 'd',
      name: 'Renewal',
      account: 'Acme',
      stage: '',
      outcome: 'open',
      win_likelihood_band: null,
      band_evidence: '',
      velocity: { signal: 'no-hard-date-found', evidence: '' },
      meetings: [{ file: 'call.md', date: '2026-01-10', title: 'Call' }],
      signals: [],
      missed_signals: [],
      feedback: []
    }
  ],
  meetings: [
    {
      source_file: 'call.md',
      date: '2026-01-10',
      title24: 'Call',
      sentiment: 'good',
      topics: ['Renewal date'],
      account: null
    }
  ]
})

describe('the mood of a call is labelled as a mood', () => {
  it('on the deal page, not as a grade of the call', () => {
    const html = renderToStaticMarkup(<DealView data={data} />)
    expect(html).toContain('Mood of each call')
    expect(html).not.toContain('How each call went')
    expect(html).toContain('title="Mood: Good"')
  })

  it('in the meeting list, not in the words used for win likelihood alone', () => {
    const html = renderToStaticMarkup(<MeetingsView data={data} />)
    expect(html).toContain('title="Mood: Good"')
    expect(html).not.toContain('title="Good"')
  })
})
