import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { DashboardData, GraphNode, MeetingFeedRow } from '../types/data'
import { GraphView } from './GraphView'

vi.mock('react-router-dom', () => ({
  useNavigate: () => () => {},
  useSearchParams: () => [new URLSearchParams(), () => {}]
}))

vi.mock('vis-network/standalone', () => ({
  Network: class {
    destroy() {}
    on() {}
    once() {}
    setOptions() {}
    focus() {}
    selectNodes() {}
    getConnectedNodes() {
      return []
    }
  }
}))

vi.mock('vis-data', () => ({
  DataSet: class {
    getIds() {
      return []
    }
    update() {}
    remove() {}
  }
}))

type Row = MeetingFeedRow & { wordCount?: number; note?: string; hasTranscript?: boolean }

const node = (over: Partial<GraphNode>): GraphNode => ({
  id: 'meeting:empty-md',
  label: 'Empty transcript',
  type: 'meeting',
  degree: 0,
  community_id: 0,
  community_label: 'Empty transcript',
  ...over
})

const meeting = (over: Partial<Row> = {}): Row => ({
  slug: 'empty-md',
  file: 'empty.md',
  title24: 'Empty transcript',
  date: '2026-01-02',
  account: null,
  sentiment: 'mixed',
  topics: [],
  ...over
})

const data = (nodes: GraphNode[], feed: Row[]): DashboardData =>
  ({
    meta: { is_placeholder: false, note: 'fixture', generated: '2026-01-01T00:00:00.000Z', n_deals: 0 },
    deals: [],
    coaching_insights: [],
    account_graph: { nodes, edges: [] },
    account_summaries: [],
    sector_summaries: [],
    accounts: [],
    people: [],
    meetings_feed: feed,
    warnings: [],
    ingest_errors: [],
    status: { meetings: feed.length, people: 0, accounts: 0, deals: 0, nodes: nodes.length, edges: 0 }
  }) as DashboardData

const render = (d: DashboardData) => renderToStaticMarkup(<GraphView data={d} />)

describe('GraphView content-free meetings', () => {
  it('renders the empty sentence and no node titled after a content-free meeting', () => {
    const html = render(data([node({})], [meeting()]))
    expect(html).toContain('No relationship from a meeting with a transcript or a note.')
    expect(html).not.toContain('Empty transcript')
  })

  it('keeps a real account, the win/loss filters, and a scrolling inspector', () => {
    const html = render(
      data(
        [
          node({
            id: 'account:acme',
            label: 'Acme',
            type: 'account',
            account: 'Acme',
            sector: 'Retail',
            degree: 1,
            community_id: 1,
            community_label: 'Acme'
          }),
          node({})
        ],
        [meeting()]
      )
    )
    expect(html).toContain('Acme')
    expect(html).toContain('Win-likelihood band')
    expect(html).not.toContain('Empty transcript')
    expect(html).toMatch(/inspector-pane[^"]*shrink-0[^"]*overflow-y-auto/)
    expect(html).toMatch(/<aside class="[^"]*\bmin-h-0\b[^"]*\boverflow-y-auto\b/)
  })

  it('keeps the graph when the only node is a meeting that has a note', () => {
    const html = render(
      data(
        [node({ id: 'meeting:roadmap-md', label: 'Roadmap review' })],
        [meeting({ slug: 'roadmap-md', file: 'roadmap.md', title24: 'Roadmap review', note: 'a real note' })]
      )
    )
    expect(html).not.toContain('No relationship from a meeting with a transcript or a note.')
    expect(html).toContain('Win-likelihood band')
    expect(html).toContain('inspector-pane')
  })
})

describe('GraphView group colours', () => {
  it('gives each group shown its own colour, whatever its id', () => {
    const account = (name: string, community_id: number) =>
      node({ id: `account:${name}`, label: name, type: 'account', account: name, community_id, community_label: name })
    // Three ids that fall on the same place of the ten colours.
    const html = render(data([account('Acme', 1), account('Globex', 11), account('Initech', 21)], []))
    const dots = [...html.matchAll(/h-2\.5 w-2\.5 rounded-full" style="background:(#[0-9A-F]{6})/g)].map((m) => m[1])
    expect(dots).toHaveLength(3)
    expect(new Set(dots).size).toBe(3)
  })
})
