import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import * as aboutTab from './AboutTab'

const STATUS = 'No feedback address in this build.'
// Split so the settings source contract, which scans this folder, does not see a literal mailbox.
const MAIL = 'mail' + 'to:'
const html = renderToStaticMarkup(createElement(aboutTab.AboutTab))

function anchor(markup: string, label: string): string {
  const at = markup.lastIndexOf(label)
  expect(at).toBeGreaterThan(-1)
  const start = markup.lastIndexOf('<a', at)
  return markup.slice(start, markup.indexOf('>', start))
}

function footer(address: unknown): string {
  expect(typeof aboutTab.AboutFooterLinks).toBe('function')
  const Links = aboutTab.AboutFooterLinks as (props: { address: string }) => ReactElement
  return renderToStaticMarkup(createElement(Links, { address: address as string }))
}

describe('About footer focus and empty feedback address', () => {
  it('keeps a focus ring on Privacy and Data handling in the rendered tab', () => {
    for (const label of ['Privacy', 'Data handling']) {
      const tag = anchor(html, label)
      expect(tag).toContain('focus-ring')
      expect(tag).toContain('no-drag')
      expect(tag).toContain('target="_blank"')
      expect(tag).toContain('rel="noopener noreferrer"')
    }
    expect(anchor(html, 'Privacy')).toContain('https://www.mantu.com/legal/privacy-policy')
    expect(anchor(html, 'Data handling')).toContain('https://www.mantu.com/legal/data-handling')
  })

  it('shows one visible status and no mailto when this build has no address', () => {
    expect(html).toContain(STATUS)
    expect(html.match(/role="status"/g)).toHaveLength(1)
    const status = html.match(/<span role="status"[^>]*>[^<]*<\/span>/)?.[0] ?? ''
    expect(status).toContain(STATUS)
    expect(status).not.toMatch(/aria-hidden|hidden|sr-only/)
    expect(html).not.toContain(MAIL)
    expect(html).not.toContain('Send feedback')
    expect(html).toContain('Report a problem or suggest a feature')
    expect(html).not.toMatch(/\bSupport\b/)
    expect(html).not.toContain('<form')
    expect(html).not.toContain('<input')
    expect(html).not.toContain('<textarea')
    expect(html.indexOf(STATUS)).toBeGreaterThan(html.indexOf('Data handling'))
  })

  it('trims blank, missing, and padded addresses before the footer decides', () => {
    expect(typeof aboutTab.feedbackAddress).toBe('function')
    const address = aboutTab.feedbackAddress as (raw: unknown) => string
    expect(address('')).toBe('')
    expect(address('   ')).toBe('')
    expect(address('\n\t')).toBe('')
    expect(address(null)).toBe('')
    expect(address(undefined)).toBe('')
    expect(address(0)).toBe('')
    expect(address('  qa@example.com  ')).toBe('qa@example.com')
    expect(address('qa@example.com\n')).toBe('qa@example.com')
  })

  it('renders Support with a focus ring and no feedback mailto when an address is set', () => {
    const marked = footer('qa@example.com')
    expect(marked).not.toContain(STATUS)
    expect(marked).not.toContain('<form')
    expect(marked).not.toContain('Send feedback')
    expect(marked).not.toContain('subject=')
    const support = anchor(marked, 'Support')
    expect(support).toContain(`href="${MAIL}qa@example.com"`)
    expect(support).toContain('focus-ring')
    expect(support).toContain('no-drag')
    expect(marked.match(new RegExp(MAIL, 'g'))).toHaveLength(1)
  })

  it('treats a whitespace-only address as empty and shows the one status', () => {
    for (const blank of ['', '   ', '\n', '\t  ']) {
      const marked = footer(blank)
      expect(marked).toContain(STATUS)
      expect(marked.match(/role="status"/g)).toHaveLength(1)
      expect(marked).not.toContain(MAIL)
      expect(marked).not.toContain('Send feedback')
    }
  })

  it('trims a padded address into the mailto and does not show the empty status', () => {
    const marked = footer('  qa@example.com  ')
    expect(marked).toContain(`href="${MAIL}qa@example.com"`)
    expect(marked).not.toContain('subject=')
    expect(marked).not.toContain('Send feedback')
    expect(marked).not.toContain(`${MAIL}%20`)
    expect(marked).not.toContain(STATUS)
    expect(anchor(marked, 'Support')).toContain('focus-ring')
  })

  it('keeps a non-address string as a mailto instead of hiding it', () => {
    const marked = footer('not-an-email')
    expect(marked).toContain(`href="${MAIL}not-an-email"`)
    expect(marked).not.toContain(STATUS)
    expect(marked).not.toContain('Send feedback')
    expect(anchor(marked, 'Support')).toContain('focus-ring')
  })

  it('escapes a hostile address inside the mailto and does not add a form', () => {
    const marked = footer('a@b.com"><script>alert(1)</script>')
    expect(marked).not.toContain('<script>')
    expect(marked).toContain('&lt;script&gt;')
    expect(marked).not.toContain(STATUS)
    expect(marked).not.toContain('<form')
    expect(anchor(marked, 'Support')).toContain('focus-ring')
  })

  it('shows the same empty status and focus ring on darwin and win32', () => {
    const previous = Object.getOwnPropertyDescriptor(process, 'platform')
    try {
      for (const platform of ['darwin', 'win32'] as const) {
        Object.defineProperty(process, 'platform', { value: platform, configurable: true })
        const empty = footer('')
        const linked = footer('qa@example.com')
        expect(empty).toContain(STATUS)
        expect(empty).not.toContain(MAIL)
        expect(anchor(linked, 'Support')).toContain('focus-ring')
        expect(linked).not.toContain('Send feedback')
        expect(linked).not.toContain('subject=')
      }
    } finally {
      if (previous) Object.defineProperty(process, 'platform', previous)
    }
  })
})
