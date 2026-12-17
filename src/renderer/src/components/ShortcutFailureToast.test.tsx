import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import { ShortcutFailureToast } from './ShortcutFailureToast'

const OPEN = 'Open Shortcuts → Keyboard shortcuts'
const MESSAGE =
  'Show / hide shortcut Ctrl+Shift+H is used by another app. ' +
  'Choose a different one in Shortcuts → Keyboard shortcuts.'

function buttonTexts(html: string): string[] {
  return [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].map((match) => {
    const attrs = match[1] ?? ''
    const inner = (match[2] ?? '')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    const labelled = /aria-label="([^"]*)"/.exec(attrs)
    return inner.length > 0 ? inner : (labelled?.[1] ?? '')
  })
}

function toastHtml(message: string | null): string {
  return renderToStaticMarkup(<ShortcutFailureToast message={message} onOpenShortcuts={vi.fn()} onDismiss={vi.fn()} />)
}

describe('ShortcutFailureToast (D10-5)', () => {
  it('is a non-modal status whose action names Identity and Keyboard shortcuts', () => {
    const html = toastHtml(MESSAGE)
    expect(buttonTexts(html)).toEqual([OPEN, 'Dismiss'])
    expect(html).toContain('role="status"')
    expect(html).toContain('aria-live="polite"')
    expect(html).not.toContain('role="alertdialog"')
    // The action names the section too, never a bare "Open Shortcuts".
    expect(buttonTexts(html)).not.toContain('Open Shortcuts')
    expect(html).not.toContain('Settings → Shortcuts')
    expect(html).not.toMatch(/Settings\s*→\s*Shortcuts/)
    expect(html).toContain('is used by another app')
    expect(html).toContain('focus-ring')
    expect(html).not.toContain('truncate')
    expect(html).not.toMatch(/\bautoFocus\b|autofocus=/i)
  })

  it('escapes an accelerator in the message and hides the decorative icon', () => {
    const html = toastHtml('Show / hide shortcut <img src=x onerror=alert(1)> is used by another app.')
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;img')
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"/)
    expect(buttonTexts(html)).toEqual([OPEN, 'Dismiss'])
  })

  it('uses fade-up so reduced motion zeroes the entrance, with no inline animation', () => {
    const html = toastHtml(MESSAGE)
    expect(buttonTexts(html)).toEqual([OPEN, 'Dismiss'])
    expect(html).toContain('fade-up')
    expect(html).not.toMatch(/style="[^"]*animation/)
    const css = readFileSync(join(__dirname, '../styles/overlay-motion.css'), 'utf8')
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*animation-duration:\s*0ms/)
  })

  it('renders nothing without a message', () => {
    expect(toastHtml(null)).toBe('')
  })

  it('keeps both actions as buttons, and Dismiss does not use the open label', () => {
    const html = toastHtml(MESSAGE)
    expect(html.match(/<button\b[^>]*type="button"/g)?.length).toBe(2)
    expect(buttonTexts(html)).toContain('Dismiss')
    expect(buttonTexts(html)[0]).toBe(OPEN)
  })

  it('is mounted by OverlayToasts, which also widens the minimized pill for it', () => {
    const { text } = readModuleSource(__dirname, './OverlayToasts')
    expect(text).toMatch(/<ShortcutFailureToast[\s\S]*onOpenShortcuts=/)
    expect(text).toMatch(/useShortcutFailureToast\(\)/)
    expect(text).toMatch(/shortcutToast\.message/)
  })

  it('names the destination in source, and the click opens the Shortcuts tab', () => {
    const toast = readModuleSource(__dirname, './ShortcutFailureToast').text
    const bar = readModuleSource(__dirname, '../features/bar/BarContainer').text
    expect(toast).not.toContain('Open Shortcuts')
    expect(toast).not.toContain('Settings → Shortcuts')
    expect(toast).toContain('SHORTCUT_FAILURE_DESTINATION')
    expect(toast).toMatch(/onOpenShortcuts\(\)\s*\n\s*onDismiss\(\)/)
    expect(bar).toMatch(/onOpenShortcuts=\{\(\) => openSettings\('shortcuts'\)\}/)
  })
})
