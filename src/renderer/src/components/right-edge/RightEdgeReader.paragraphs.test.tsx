import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { TranscriptLine } from '@shared/ipc'
import { RightEdgeReaderTranscript } from './RightEdgeReader'
import type { RightEdgeStrings } from '../../lib/right-edge/strings'

const render = (lines: TranscriptLine[]): string =>
  renderToStaticMarkup(<RightEdgeReaderTranscript lines={lines} strings={{} as RightEdgeStrings} youLabel="Me" />)

describe('LISTEN-AC-27 reader transcript paragraphs', () => {
  it('renders one item per speaker turn with the pending text dimmed inline', () => {
    const html = render([
      { speaker: 'them', text: 'first part', t: 1_000 },
      { speaker: 'them', text: 'second part', t: 2_000 },
      { speaker: 'them', text: 'still say', t: 3_000, provisional: true },
      { speaker: 'you', text: '…', t: 4_000, provisional: true }
    ])
    expect(html.split('re-reader__line"').length - 1).toBe(2)
    expect(html).toContain(
      '<span>first part</span><span> second part</span> <span class="re-reader__pending" aria-hidden="true">still say</span>'
    )
    // Only the pending-only paragraph is marked provisional.
    expect(html.split('data-provisional').length - 1).toBe(1)
    // The list is aria-live, so the pending-only item (a label with no committed text) is hidden from it.
    expect(html.split('aria-hidden="true"').length - 1).toBe(2)
    expect(html).toMatch(/<li class="re-reader__line"[^>]*data-speaker="you"[^>]*aria-hidden="true"/)
  })

  it('stays one item when a name attaches late and labels it with that name', () => {
    const html = render([
      { speaker: 'them', text: 'one', t: 1_000 },
      { speaker: 'them', text: 'two', t: 2_000, name: 'Ana Test' }
    ])
    expect(html.split('re-reader__line"').length - 1).toBe(1)
    expect(html).toContain('>Ana Test<')
  })
})
