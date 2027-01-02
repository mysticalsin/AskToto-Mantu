import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { isScreenCapturePermissionError } from '@shared/screen-capture'
import { ReviewExportMenu } from '../components/review/ReviewActions'
import { SCREEN_CONTEXT_LOST_NOTICE, screenMissedNotice } from './ask-context'

describe('screen walk: screen notice and export menu', () => {
  it('with screen permission off, offers the setting instead of "ask again"', () => {
    const off = screenMissedNotice('denied')
    expect(off).not.toContain('Ask again')
    expect(isScreenCapturePermissionError(off)).toBe(true)
    expect(screenMissedNotice('granted')).toBe(SCREEN_CONTEXT_LOST_NOTICE)
  })

  it('names Capture screen, the one way to include it: asking again never captures', () => {
    expect(screenMissedNotice('granted')).toContain('Use Capture screen to include it.')
    expect(screenMissedNotice('granted')).not.toContain('Ask again')
  })

  it('the Export menu floats over the page instead of pushing the button row', () => {
    const html = renderToStaticMarkup(
      createElement(ReviewExportMenu, {
        canExport: true,
        jsonCopied: false,
        onExportJson: () => undefined,
        pdfMarkdown: 'Notes'
      })
    )
    expect(html).toMatch(/role="menu"[^>]*class="[^"]*\babsolute\b/)
  })
})
