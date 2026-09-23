import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import type { DashboardData } from '../types/data'
import { MeetingsView } from './MeetingsView'

const render = (unindexed_sources: DashboardData['unindexed_sources'] = []) => {
  vi.stubGlobal('window', { intelligence: { backfill: vi.fn() } })
  const data = {
    meetings_feed: [],
    account_graph: { nodes: [] },
    unindexed_sources
  } as unknown as DashboardData
  return renderToStaticMarkup(
    <MemoryRouter>
      <MeetingsView data={data} status={null} refreshStatus={async () => null} />
    </MemoryRouter>
  )
}

afterEach(() => vi.unstubAllGlobals())

describe('MeetingsView unindexed sources', () => {
  it('shows durable queued and failed sources without manufacturing meeting details', () => {
    const html = render([
      { file: 'recording-one.md', state: 'queued' },
      { file: 'recording-two.md', state: 'failed' },
      { file: 'recording-three.md', state: 'manual-retry' }
    ])
    expect(html).toContain('recording-one.md')
    expect(html).toContain('recording-two.md')
    expect(html).toContain('recording-three.md')
    expect(html).toContain('Waiting to index')
    expect(html).toContain('Indexing failed')
    expect(html).toContain('Manual retry needed')
    expect(html).toContain('Retry indexing')
    expect(html).toContain('0 indexed')
    expect(html).not.toContain('Jan 1')
    expect(html).not.toContain('Unknown account')
  })

  it('does not show the retry section when there are no unindexed source records', () => {
    const html = render()
    expect(html).not.toContain('Retry indexing')
    expect(html).toContain('No meetings indexed yet')
  })
})
