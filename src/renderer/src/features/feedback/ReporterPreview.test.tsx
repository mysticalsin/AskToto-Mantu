import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { FeedbackPreview } from '@shared/feedback-ipc'
import { ReporterPreview } from './ReporterPreview'

const TOKEN = 'sk-abcdefghijklmnopqrstuvwxyz1234'

function preview(over: Partial<FeedbackPreview> = {}): FeedbackPreview {
  return {
    sha256: 'ab',
    bytes: 12,
    kind: 'bug',
    text: 'line [redacted key]',
    files: [{ name: 'app.log', bytes: 24, sha256: 'cd', redactions: 2, text: 'boot [redacted key]' }],
    screenshot: null,
    totalBytes: 36,
    limitNote: null,
    ...over
  }
}

describe('ReporterPreview', () => {
  it('shows the scrubbed text, each attachment, and the total', () => {
    const html = renderToStaticMarkup(createElement(ReporterPreview, { preview: preview() }))
    expect(html).toContain('line [redacted key]')
    expect(html).toContain('app.log')
    expect(html).toContain('24 bytes')
    expect(html).toContain('2 redacted')
    expect(html).toContain('boot [redacted key]')
    expect(html).toContain('36 bytes')
    expect(html).not.toContain(TOKEN)
    expect(html).not.toContain('mailto:')
  })

  it('shows an empty attachment list without inventing a file', () => {
    const html = renderToStaticMarkup(
      createElement(ReporterPreview, { preview: preview({ files: [], text: 'plain' }) })
    )
    expect(html).toContain('plain')
    expect(html).not.toContain('app.log')
    expect(html).not.toContain('<img')
  })

  it('shows the window thumbnail and keeps a hostile file name as text', () => {
    const html = renderToStaticMarkup(
      createElement(ReporterPreview, {
        preview: preview({
          files: [{ name: '<script>.log', bytes: 1, sha256: 'ef', redactions: 0, text: '<b>kept</b>' }],
          screenshot: { width: 8, height: 4, bytes: 3, base64: 'QUFB' }
        })
      })
    )
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;.log')
    expect(html).toContain('&lt;b&gt;kept&lt;/b&gt;')
    expect(html).toContain('data:image/jpeg;base64,QUFB')
    expect(html).toContain('alt="Métis window"')
  })

  it('PLATFORM-AC-36: lists the diagnostics zip with each entry, its size and its redaction count', () => {
    const html = renderToStaticMarkup(
      createElement(ReporterPreview, {
        preview: preview({
          zip: {
            name: 'diagnostics-MFB-1.zip',
            bytes: 2048,
            entries: [
              { name: 'main.log', bytes: 900, redactions: 3, truncated: true },
              { name: 'README.txt', bytes: 300, redactions: 0, truncated: false }
            ],
            note: 'Long logs were cut to their newest part.'
          }
        })
      })
    )
    expect(html).toContain('data-preview="zip"')
    expect(html).toContain('diagnostics-MFB-1.zip')
    expect(html).toContain('2048 bytes')
    expect(html).toContain('main.log')
    expect(html).toContain('900 bytes')
    expect(html).toContain('3 redacted')
    expect(html).toContain('README.txt')
    expect(html).toContain('newest part')
  })

  it('PLATFORM-AC-36: shows no zip block when none will be attached', () => {
    expect(renderToStaticMarkup(createElement(ReporterPreview, { preview: preview() }))).not.toContain(
      'data-preview="zip"'
    )
    expect(renderToStaticMarkup(createElement(ReporterPreview, { preview: preview({ zip: null }) }))).not.toContain(
      'data-preview="zip"'
    )
  })
})
