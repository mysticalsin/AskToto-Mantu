/** The meeting record loads late. It must not push the "Show Transcript" button down when it does. */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ReviewTranscript } from './ReviewTranscript'

vi.mock('../MeetingRecordPanel', () => ({ MeetingRecordPanel: () => <section>the meeting record</section> }))

const noop = (): void => {}
const render = (open: boolean): string =>
  renderToStaticMarkup(
    <ReviewTranscript
      savedFile="2026-10-26-sync.md"
      speechLines={[{ speaker: 'them', text: 'Hello.', t: 1_700_000_000_000 }]}
      open={open}
      onOpenChange={noop}
      copied={false}
      copyError={null}
      onCopy={noop}
    />
  )

describe('where the saved meeting record is drawn', () => {
  it('is below a closed transcript, so nothing above its button changes when the record arrives', () => {
    const html = render(false)
    expect(html.indexOf('Show Transcript')).toBeGreaterThan(-1)
    expect(html.indexOf('Show Transcript')).toBeLessThan(html.indexOf('the meeting record'))
  })

  it('stays above a transcript that opens with the Review', () => {
    const html = render(true)
    expect(html.indexOf('the meeting record')).toBeLessThan(html.indexOf('Full transcript'))
  })
})
