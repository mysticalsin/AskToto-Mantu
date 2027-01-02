import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { shortDate } from '../lib/dates'
import { sourceIndex } from '../lib/sources'
import type { DashboardData } from '../types/data'
import { askToOpen, Source, SourcesContext } from './Source'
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

  it('shows a quote once when it only repeats the sentence above it', () => {
    expect(render(<Source file={FILE} quote="Send the proposal." said="Send the proposal" showQuote />)).not.toContain('<q')
    expect(render(<Source file={FILE} quote="I will send it" said="Send the proposal" showQuote />)).toContain('I will send it')
  })

  it('tells two meetings with one title on one day apart by their time', () => {
    const twin = (at: string) => ({ file: `2026-12-18_${at}00-call.md`, date: '2026-12-18', title: 'Contoso sync' })
    const html = render(<Timeline meetings={[twin('0900'), twin('1430')]} />)
    expect(html).toContain('09:00')
    expect(html).toContain('14:30')
  })
})

describe('a source opens its meeting in Métis', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('is a button when the app can open it, and plain text for a meeting the data does not know', () => {
    vi.stubGlobal('window', { intelligence: { openSource: vi.fn() } })
    expect(render(<Source file={FILE} quote="I will send it" />)).toContain('<button type="button"')
    expect(render(<Source file="gone.md" />)).not.toContain('<button')
    expect(render(<Timeline meetings={[{ file: FILE, date: '2026-12-10', title: 'Contoso pricing review' }]} />)).toContain('<button')
  })

  it('sends the file and the passage, and says in words when main refuses', async () => {
    const openSource = vi.fn(async () => ({ ok: false, error: 'This meeting is not available.' }))
    vi.stubGlobal('window', { intelligence: { openSource } })
    expect(await askToOpen(FILE, 'I will send it')).toBe('This meeting is not available.')
    expect(openSource).toHaveBeenCalledWith(FILE, 'I will send it')
  })
})
