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

function tile(html: string, label: string): string {
  const escaped = label.replace(/[().]/g, '\\$&')
  const match = html.match(new RegExp(`text-3xl[^>]*>([^<]*)</div>\\s*<div[^>]*>${escaped}`))
  if (!match) throw new Error(`missing tile ${label}`)
  return match[1]
}

describe('StatsView time saved', () => {
  it('shows no positive time-saved figure for one meeting with no content signal', () => {
    const html = render(shell([row()]))
    expect(tile(html, 'Time saved (est.)')).toBe('—')
    expect(html).not.toContain('13 min')
    expect(html).not.toContain('write-up avoided')
  })

  it('shows an estimate for a meeting that has a note, and an em dash when there are no meetings', () => {
    const noted = render(
      shell([row({ slug: 'note-md', file: 'note.md', title24: 'Roadmap', note: 'one two three four five' })])
    )
    expect(tile(noted, 'Time saved (est.)')).toBe('1 min')
    expect(noted).not.toContain('write-up avoided')
    const none = render(shell([], 0))
    expect(tile(none, 'Time saved (est.)')).toBe('—')
  })

  it('credits transcript words and ignores a blank, zero, or non-finite count', () => {
    expect(tile(render(shell([row({ wordCount: 360 })])), 'Time saved (est.)')).toBe('2 min')
    expect(tile(render(shell([row({ note: '   ' })])), 'Time saved (est.)')).toBe('—')
    expect(tile(render(shell([row({ wordCount: 0 })])), 'Time saved (est.)')).toBe('—')
    expect(tile(render(shell([row({ wordCount: Number.NaN })])), 'Time saved (est.)')).toBe('—')
    expect(tile(render(shell([row({ wordCount: -4 })])), 'Time saved (est.)')).toBe('—')
  })

  it('does not credit a content-free meeting that sits beside one with a note', () => {
    const html = render(
      shell([
        row(),
        row({ slug: 'note-md', file: 'note.md', title24: 'Roadmap', note: 'one two three four five' })
      ])
    )
    expect(tile(html, 'Time saved (est.)')).toBe('1 min')
  })

  it('keeps the note when an empty duplicate of the same file is listed first', () => {
    const html = render(
      shell([
        row({ slug: 'note-md', file: 'note.md', title24: 'Roadmap' }),
        row({ slug: 'note-md', file: 'note.md', title24: 'Roadmap', note: 'one two three four five' })
      ])
    )
    expect(tile(html, 'Time saved (est.)')).toBe('1 min')
  })

  it('does not invent minutes from a transcript flag, a blank count, or the meeting counter', () => {
    expect(tile(render(shell([row({ hasTranscript: true })])), 'Time saved (est.)')).toBe('—')
    expect(tile(render(shell([row({ wordCount: Number.POSITIVE_INFINITY })])), 'Time saved (est.)')).toBe('—')
    expect(tile(render(shell([row({ wordCount: '360' as unknown as number })])), 'Time saved (est.)')).toBe('—')
    expect(tile(render(shell([], 4)), 'Time saved (est.)')).toBe('—')
    expect(tile(render(shell([row({ wordCount: 180 * 60 })])), 'Time saved (est.)')).toBe('1 h')
    expect(tile(render(shell([row({ wordCount: 180 * 90 })])), 'Time saved (est.)')).toBe('1.5 h')
  })
})
