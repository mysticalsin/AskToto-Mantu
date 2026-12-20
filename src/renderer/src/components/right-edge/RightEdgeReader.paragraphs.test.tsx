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
    expect(html).toMatch(/<li class="re-reader__line"[^>]*data-speaker="you"[^>]*aria-hidden="true"/)
    // The mixed paragraph is announced: its <li> is not hidden, only the dimmed partial inside it is.
    expect(html).not.toMatch(/<li class="re-reader__line"[^>]*data-speaker="them"[^>]*aria-hidden/)
    // Every dimmed pending span is hidden, one per paragraph that has pending text.
    expect(html.split('class="re-reader__pending" aria-hidden="true"').length - 1).toBe(2)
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
