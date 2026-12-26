import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ReviewHeader } from './ReviewHeader'

describe('ReviewHeader close button', () => {
  it('renders a top-right Close button for live post-meeting summaries and past-meeting reviews', () => {
    const liveHtml = renderToStaticMarkup(
      <ReviewHeader
        durationSec={651}
        speakerCountLabel="4 speakers"
        speechLines={[]}
        talkLines={[]}
        isPastMeeting={false}
        onClose={() => undefined}
      />
    )
    expect(liveHtml).toContain('data-review-close=""')
    expect(liveHtml).toContain('aria-label="Close summary"')
    expect(liveHtml).toContain('Duration 10:51')
    expect(liveHtml).toContain('4 speakers')

    const pastHtml = renderToStaticMarkup(
      <ReviewHeader
        meetingMeta={{ title: 'Copel Weekly', date: '2026-12-16' }}
        durationSec={651}
        speakerCountLabel="4 speakers"
        speechLines={[]}
        talkLines={[]}
        isPastMeeting
        onClose={() => undefined}
      />
    )
    expect(pastHtml).toContain('data-review-close=""')
    expect(pastHtml).toContain('aria-label="Close review"')
    expect(pastHtml).toContain('Copel Weekly')
  })

  it('omits the Close button when onClose is not supplied', () => {
    const html = renderToStaticMarkup(
      <ReviewHeader
        durationSec={60}
        speakerCountLabel="2 speakers"
        speechLines={[]}
        talkLines={[]}
        isPastMeeting={false}
      />
    )
    expect(html).not.toContain('data-review-close')
  })
})
