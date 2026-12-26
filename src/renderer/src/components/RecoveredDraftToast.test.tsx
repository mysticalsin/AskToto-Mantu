import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { RecoveredDraftToast } from './RecoveredDraftToast'

describe('RecoveredDraftToast', () => {
  it('shows only the recovered count and an action to open History', () => {
    const html = renderToStaticMarkup(<RecoveredDraftToast count={2} onOpenHistory={vi.fn()} onDismiss={vi.fn()} />)

    const one = renderToStaticMarkup(<RecoveredDraftToast count={1} onOpenHistory={vi.fn()} onDismiss={vi.fn()} />)

    expect(html).toContain('2 interrupted meetings recovered')
    expect(one).toContain('1 interrupted meeting recovered')
    expect(html).toContain('Review them in History.')
    expect(one).toContain('Review it in History.')
    expect(html).toMatch(/>\s*History\s*<\/button>/)
    expect(one).toMatch(/>\s*History\s*<\/button>/)
    expect(html).not.toContain('Open History')
    expect(one).not.toContain('Open History')
    expect(html).not.toContain('Open full history')
    expect(html).toContain('aria-label="Dismiss recovered meetings notice"')
    expect(html).not.toContain('transcript text')
    expect(html).not.toContain('speaker name')
  })

  it('does not render for an empty or invalid count', () => {
    for (const count of [0, -0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      expect(
        renderToStaticMarkup(<RecoveredDraftToast count={count} onOpenHistory={() => {}} onDismiss={() => {}} />)
      ).toBe('')
    }
  })

  it('puts a focus ring on History and Dismiss so a keyboard user can see them', () => {
    const html = renderToStaticMarkup(<RecoveredDraftToast count={1} onOpenHistory={vi.fn()} onDismiss={vi.fn()} />)
    const open = buttonOpenTag(html, '>History<')
    const dismiss = buttonOpenTag(html, 'aria-label="Dismiss recovered meetings notice"')
    for (const tag of [open, dismiss]) {
      expect(tag).toContain('type="button"')
      expect(tag).toContain('focus-ring')
      expect(tag).toContain('no-drag')
      expect(tag).not.toContain('disabled')
    }
    expect(dismiss).toContain('aria-label="Dismiss recovered meetings notice"')
  })
})

function buttonOpenTag(html: string, marker: string): string {
  const at = html.indexOf(marker)
  expect(at).toBeGreaterThan(-1)
  const start = html.lastIndexOf('<button', at)
  return html.slice(start, html.indexOf('>', start))
}
