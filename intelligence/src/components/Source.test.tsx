import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { shortDate } from '../lib/dates'
import { sourceIndex } from '../lib/sources'
import type { DashboardData } from '../types/data'
import { Source, SourcesContext } from './Source'
import { Timeline } from './Timeline'

const FILE = '2026-12-10-1400-52.md'
const data = {
  meetings_feed: [{ slug: '2026-12-10-1400-52-md', title24: 'Contoso pricing', date: '2026-12-10' }],
  deals: [{ meetings: [{ file: FILE, date: '2026-12-10', title: 'Contoso pricing review' }] }],
  accounts: [],
  people: []
} as unknown as DashboardData

const render = (node: React.ReactNode) =>
  renderToStaticMarkup(<SourcesContext.Provider value={sourceIndex(data)}>{node}</SourcesContext.Provider>)

describe('a source names the meeting and the day, never the file', () => {
  it('writes one date style, with the year only when it is not this one', () => {
    expect(shortDate('2026-12-21', '2026-12-23')).toBe('21 Dec')
    expect(shortDate('2025-01-03T23:00:00Z', '2026-12-23')).toBe('3 Jan 2025')
    expect(shortDate('', '2026-12-23')).toBe('')
    expect(shortDate('soon', '2026-12-23')).toBe('')
  })

  it('finds the title and date from the file and shows no file name and no link', () => {
    const html = render(<Source file={FILE} quote="" showQuote />)
    expect(html).toContain('Contoso pricing review, 10 Dec')
    expect(html).toContain('No exact words kept')
    expect(html).not.toContain(FILE)
    expect(html).not.toContain('<a')
  })

  it('says so when the meeting is unknown or was not kept', () => {
    expect(render(<Source file="gone.md" />)).not.toContain('gone.md')
    expect(render(<Source file="" />)).toContain('Source not kept')
  })

  it('shows meeting history in the same style', () => {
    const html = render(<Timeline meetings={[{ file: 'x.md', date: '2025-03-05', title: '' }]} />)
    expect(html).toContain('5 Mar 2025')
    expect(html).not.toContain('x.md')
  })
})
