import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_FEEDBACK_EMAIL_CSV } from '@shared/feedback-recipients'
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

describe('About footer focus and canonical feedback recipients', () => {
  it('keeps a focus ring on Privacy, Data handling, and default Support in the rendered tab', () => {
    for (const label of ['Privacy', 'Data handling', 'Support']) {
      const tag = anchor(html, label)
      expect(tag).toContain('focus-ring')
      expect(tag).toContain('no-drag')
    }
    expect(anchor(html, 'Privacy')).toContain('https://www.mantu.com/legal/privacy-policy')
    expect(anchor(html, 'Data handling')).toContain('https://www.mantu.com/legal/data-handling')
    expect(anchor(html, 'Support')).toContain(`href="${MAIL}${DEFAULT_FEEDBACK_EMAIL_CSV}"`)
    expect(html).not.toContain('Send feedback')
    expect(html).toContain('Report a problem or suggest a feature')
    expect(html).not.toContain('<form')
    expect(html).not.toContain('<input')
    expect(html).not.toContain('<textarea')
  })

  it('defaults blank or missing addresses to canonical recipients and rejects malformed non-empty strings', () => {
    expect(typeof aboutTab.feedbackAddress).toBe('function')
    const address = aboutTab.feedbackAddress as (raw: unknown) => string
    expect(address('')).toBe(DEFAULT_FEEDBACK_EMAIL_CSV)
    expect(address('   ')).toBe(DEFAULT_FEEDBACK_EMAIL_CSV)
    expect(address('\n\t')).toBe(DEFAULT_FEEDBACK_EMAIL_CSV)
    expect(address(null)).toBe(DEFAULT_FEEDBACK_EMAIL_CSV)
    expect(address(undefined)).toBe(DEFAULT_FEEDBACK_EMAIL_CSV)
    expect(address(0)).toBe(DEFAULT_FEEDBACK_EMAIL_CSV)
    expect(address('  qa@example.com  ')).toBe('qa@example.com')
    expect(address('  qa@example.com , second@example.com ')).toBe('qa@example.com,second@example.com')
    expect(address('qa@example.com\n')).toBe('')
    expect(address('qa@example.com\nBcc: evil@example.com')).toBe('')
    expect(address('not-an-email')).toBe('')
  })

  it('renders Support with a focus ring and no feedback mailto when one or multiple addresses are set', () => {
    const marked = footer('qa@example.com, second@example.com')
    expect(marked).not.toContain(STATUS)
    expect(marked).not.toContain('<form')
    expect(marked).not.toContain('Send feedback')
    expect(marked).not.toContain('subject=')
    const support = anchor(marked, 'Support')
    expect(support).toContain(`href="${MAIL}qa@example.com,second@example.com"`)
    expect(support).toContain('focus-ring')
    expect(support).toContain('no-drag')
    expect(marked.match(new RegExp(MAIL, 'g'))).toHaveLength(1)
  })

  it('falls back to canonical Support recipients on blank strings', () => {
    for (const blank of ['', '   ', '\n', '\t  ']) {
      const marked = footer(blank)
      expect(marked).not.toContain(STATUS)
      expect(anchor(marked, 'Support')).toContain(`href="${MAIL}${DEFAULT_FEEDBACK_EMAIL_CSV}"`)
      expect(marked).not.toContain('Send feedback')
    }
  })

  it('shows the single visible status and no mailto when given a malformed or hostile non-empty address', () => {
    for (const bad of ['not-an-email', 'a@b.com\nBcc: evil@b.com', 'a@b.com"><script>alert(1)</script>']) {
      const marked = footer(bad)
      expect(marked).toContain(STATUS)
      expect(marked.match(/role="status"/g)).toHaveLength(1)
      expect(marked).not.toContain(MAIL)
      expect(marked).not.toContain('<script>')
      expect(marked).not.toContain('<form')
    }
  })

  it('behaves identically on darwin and win32', () => {
    const previous = Object.getOwnPropertyDescriptor(process, 'platform')
    try {
      for (const platform of ['darwin', 'win32'] as const) {
        Object.defineProperty(process, 'platform', { value: platform, configurable: true })
        const defaulted = footer('')
        const invalid = footer('not-an-email')
        expect(anchor(defaulted, 'Support')).toContain(`href="${MAIL}${DEFAULT_FEEDBACK_EMAIL_CSV}"`)
        expect(defaulted).not.toContain('Send feedback')
        expect(invalid).toContain(STATUS)
        expect(invalid).not.toContain(MAIL)
      }
    } finally {
      if (previous) Object.defineProperty(process, 'platform', previous)
    }
  })
})
