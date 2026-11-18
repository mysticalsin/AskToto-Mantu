import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { TalkBar } from './TalkBar'

const render = (youShare: number | null, idle?: boolean): string =>
  renderToStaticMarkup(createElement(TalkBar, { youShare, idle }))
const visibleText = (html: string): string => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')

describe('TalkBar', () => {
  it('shows the share as a whole percentage', () => {
    expect(visibleText(render(0.62))).toContain('62% you')
  })

  it('shows no percentage and the idle line when there is not enough talk yet', () => {
    const text = visibleText(render(null))
    expect(text).toContain(LIVE_COACH_COPY.idle)
    expect(text.replace(LIVE_COACH_COPY.talkTarget, '')).not.toMatch(/\d\s*%/)
  })

  it('leaves the idle line out when told the coach is not listening', () => {
    expect(visibleText(render(null, false))).not.toContain('I will speak up')
  })

  it('marks the target zone and says the target in words', () => {
    const html = render(0.4)
    expect(html).toContain('data-zone="target"')
    expect(visibleText(html)).toContain('Aim for 35 to 50%')
  })

  it('keeps the zone in the empty bar too', () => {
    expect(render(null)).toContain('data-zone="target"')
  })
})
