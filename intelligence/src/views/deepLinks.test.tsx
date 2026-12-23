import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DashboardData } from '../types/data'
import { AccountsView } from './AccountsView'
import { BriefingView } from './BriefingView'
import { MeetingsView, Related } from './MeetingsView'
import { PeopleView } from './PeopleView'

let currentSearch = ''
let currentState: unknown = null

vi.mock('react-router-dom', () => ({
  Link: ({ to, children, ...rest }: { to: string; children?: unknown }) => (
    <a href={to} {...rest}>
      {children as never}
    </a>
  ),
  useSearchParams: () => [new URLSearchParams(currentSearch), () => {}],
  useLocation: () => ({ pathname: '/meetings', search: currentSearch ? `?${currentSearch}` : '', state: currentState })
}))

const data = {
  meta: { is_placeholder: false, note: 'fixture', generated: '2026-01-01T00:00:00.000Z', n_deals: 0 },
  accounts: [
    { slug: 'acme', name: 'Acme', sector: 'Retail', strategic: false, win_reasons: [], loss_reasons: [], meetings: [] }
  ],
  people: [
    { slug: 'ada', name: 'Ada Lovelace', role: 'CTO', account: 'Acme', meetings: [], commitments: [], stance_trail: [] }
  ],
  deals: [{ account: 'Acme', display_name: 'Acme renewal', outcome: 'open', meetingDays: ['2026-11-01'] }],
  calls: [],
  coaching_insights: [],
  account_graph: { nodes: [], edges: [] },
  account_summaries: [],
  sector_summaries: [],
  meetings_feed: [
    {
      slug: 'roadmap-md',
      file: 'roadmap.md',
      title24: 'Roadmap review',
      date: '2026-02-10',
      account: 'Acme',
      sentiment: 'good',
      topics: [],
      hasTranscript: true
    }
  ],
  warnings: [],
  ingest_errors: [],
  status: { meetings: 1, people: 1, accounts: 1, deals: 1, nodes: 0, edges: 0 }
} as unknown as DashboardData

afterEach(() => {
  currentSearch = ''
  currentState = null
  vi.restoreAllMocks()
})

describe('Intelligence deep-link recovery and highlighting', () => {
  it('gives AccountsView a clickable recovery button when ?acct= names a missing account', () => {
    currentSearch = 'acct=renamed-co'
    const html = renderToStaticMarkup(<AccountsView data={data} />)
    expect(html).toContain('No account named')
    expect(html).toContain('renamed-co')
    expect(html).toContain('Go to Acme')
  })

  it('gives PeopleView a clickable recovery button when ?person= names a missing contact', () => {
    currentSearch = 'person=former-contact'
    const html = renderToStaticMarkup(<PeopleView data={data} />)
    expect(html).toContain('No person named')
    expect(html).toContain('former-contact')
    expect(html).toContain('Go to Ada Lovelace')
  })

  it('renders AccountsView deals without missing-key React warnings even when bid_id is absent', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    renderToStaticMarkup(<AccountsView data={data} />)
    const keyWarnings = spy.mock.calls.filter((args) => String(args[0]).includes('unique "key" prop'))
    expect(keyWarnings).toHaveLength(0)
  })

  it('highlights the targeted meeting row when navigated with ?highlight= or location.state.highlight', () => {
    currentSearch = 'highlight=roadmap-md'
    const htmlFromQuery = renderToStaticMarkup(<MeetingsView data={data} />)
    expect(htmlFromQuery).toContain('data-highlighted="true"')

    currentSearch = ''
    currentState = { highlight: 'roadmap-md' }
    const htmlFromState = renderToStaticMarkup(<MeetingsView data={data} />)
    expect(htmlFromState).toContain('data-highlighted="true"')
  })
})

// The other half of the contract above: every link carries the parameter the target view reads.
describe('Intelligence deep links as they are written', () => {
  const today = new Date().toISOString().slice(0, 10)
  const meetings = [
    { file: 'kickoff.md', date: today, title: 'Kickoff' },
    { file: 'follow-up.md', date: today, title: 'Follow-up' }
  ]
  const linked = {
    ...data,
    people: [{ slug: 'ada', name: 'Ada Lovelace', account: 'Acme', meetings, commitments: [], stance_trail: [] }],
    deals: [
      {
        bid_id: 'acme-cloud',
        account: 'Acme',
        display_name: 'Acme cloud',
        outcome: 'open',
        claims: [],
        meetingDays: [today],
        meetings,
        commitments: [{ text: 'Send it', by: 'you', status: 'open', due_hint: '', quote: '', date: today, meeting: 'kickoff.md' }]
      }
    ],
    meetings_feed: [{ slug: 'kickoff-md', file: 'kickoff.md', title24: 'Kickoff', date: today, topics: [] }]
  } as unknown as DashboardData

  it('links Today to the deal and to the new meeting', () => {
    const html = renderToStaticMarkup(<BriefingView data={linked} />)
    expect(html).toContain('href="/deals?bid=acme-cloud"')
    expect(html).toContain('href="/meetings?highlight=kickoff-md"')
  })

  it('links an account to its people and deals', () => {
    const html = renderToStaticMarkup(<AccountsView data={linked} />)
    expect(html).toContain('href="/people?person=ada"')
    expect(html).toContain('href="/deals?bid=acme-cloud"')
  })

  it('links a person to the account', () => {
    expect(renderToStaticMarkup(<PeopleView data={linked} />)).toContain('href="/accounts?acct=acme"')
  })

  it('links a related meeting to the row it highlights', () => {
    const links = { people: linked.people, accounts: [], deals: [], meetings_feed: [] }
    expect(renderToStaticMarkup(<Related links={links} slug="kickoff-md" />)).toContain(
      'href="/meetings?highlight=follow-up-md"'
    )
  })
})
