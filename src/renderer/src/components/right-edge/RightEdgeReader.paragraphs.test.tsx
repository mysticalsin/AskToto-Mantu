import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { TranscriptLine } from '@shared/ipc'
import { RightEdgeReaderTranscript } from './RightEdgeReader'
import type { RightEdgeStrings } from '../../lib/right-edge/strings'

const render = (lines: TranscriptLine[]): string =>
  renderToStaticMarkup(<RightEdgeReaderTranscript lines={lines} strings={{} as RightEdgeStrings} youLabel="Me" />)

describe('LISTEN-AC-21 reader transcript paragraphs', () => {
  it('renders one item per speaker turn with the pending text dimmed inline', () => {
    const html = render([
      { speaker: 'them', text: 'first part', t: 1_000 },
      { speaker: 'them', text: 'second part', t: 2_000 },
      { speaker: 'them', text: 'still say', t: 3_000, provisional: true },
      { speaker: 'you', text: '…', t: 4_000, provisional: true }
    ])
    expect(html.split('re-reader__line"').length - 1).toBe(2)
    expect(html).toContain('first part second part <span class="re-reader__pending">still say</span>')
    // Only the pending-only paragraph is marked provisional.
    expect(html.split('data-provisional').length - 1).toBe(1)
  })
})
