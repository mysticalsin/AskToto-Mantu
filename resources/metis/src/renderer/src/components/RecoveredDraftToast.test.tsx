import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { RecoveredDraftToast } from './RecoveredDraftToast'

describe('RecoveredDraftToast', () => {
  it('shows only the recovered count and an action to open History', () => {
    const html = renderToStaticMarkup(<RecoveredDraftToast count={2} onOpenHistory={vi.fn()} onDismiss={vi.fn()} />)

    expect(html).toContain('2 interrupted meetings recovered')
    expect(html).toContain('Open History')
    expect(html).not.toContain('transcript text')
    expect(html).not.toContain('speaker name')
  })

  it('does not render for an empty or invalid count', () => {
    expect(renderToStaticMarkup(<RecoveredDraftToast count={0} onOpenHistory={() => {}} onDismiss={() => {}} />)).toBe(
      ''
    )
    expect(
      renderToStaticMarkup(<RecoveredDraftToast count={1.5} onOpenHistory={() => {}} onDismiss={() => {}} />)
    ).toBe('')
  })

  it('puts a focus ring on Open History and Dismiss so a keyboard user can see them', () => {
    const html = renderToStaticMarkup(<RecoveredDraftToast count={1} onOpenHistory={vi.fn()} onDismiss={vi.fn()} />)
    const open = buttonOpenTag(html, '>Open History<')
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
