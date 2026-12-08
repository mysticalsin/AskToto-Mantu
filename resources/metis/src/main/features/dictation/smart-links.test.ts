import { describe, expect, it } from 'vitest'
import { expandSmartLinksAndSnippets, isSafeSmartLinkUrl } from './smart-links'

describe('expandSmartLinksAndSnippets (R14)', () => {
  it('validates allowed URL protocols and rejects dangerous schemes', () => {
    expect(isSafeSmartLinkUrl('https://mantu.com')).toBe(true)
    expect(isSafeSmartLinkUrl('http://localhost:3000')).toBe(true)
    expect(isSafeSmartLinkUrl('mailto:team@mantu.com')).toBe(true)

    expect(isSafeSmartLinkUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeSmartLinkUrl('data:text/html,<script>alert(1)</script>')).toBe(false)
    expect(isSafeSmartLinkUrl('vbscript:msgbox(1)')).toBe(false)
    expect(isSafeSmartLinkUrl('file:///etc/passwd')).toBe(false)
    expect(isSafeSmartLinkUrl('not-a-url')).toBe(false)
  })

  it('expands longest-match-first, case-insensitively on word boundaries', () => {
    const out = expandSmartLinksAndSnippets('Book via my calendar link or my calendar soon, and email my email.', {
      smartLinks: [
        { trigger: 'my calendar', label: 'Calendar', url: 'https://cal.mantu.com/short' },
        { trigger: 'my calendar link', label: 'Booking Page', url: 'https://cal.mantu.com/book' },
        { trigger: 'my email', label: 'Tony', url: 'mailto:tony@mantu.com' },
        { trigger: 'evil link', label: 'Bad', url: 'javascript:alert(1)' }
      ]
    })
    expect(out).toBe(
      'Book via [Booking Page](https://cal.mantu.com/book) or [Calendar](https://cal.mantu.com/short) soon, and email [Tony](mailto:tony@mantu.com).'
    )
  })

  it('ignores unsafe smartLink URLs and expands voice snippets cleanly', () => {
    const out = expandSmartLinksAndSnippets('Use evil link and my disclaimer please.', {
      smartLinks: [{ trigger: 'evil link', label: 'XSS', url: 'javascript:alert(1)' }],
      voiceSnippets: [{ trigger: 'my disclaimer', expansion: 'Confidential - Mantu Group internal use only.' }]
    })
    expect(out).toBe('Use evil link and Confidential - Mantu Group internal use only. please.')
  })

  it('does not corrupt already-formatted Markdown links, bare URLs, or partial words', () => {
    const input =
      'Check [Portal](https://portal.mantu.com) and https://docs.mantu.com/portal plus myportal and portal.'
    const out = expandSmartLinksAndSnippets(input, {
      smartLinks: [{ trigger: 'portal', label: 'Mantu Portal', url: 'https://portal.mantu.com' }]
    })
    expect(out).toBe(
      'Check [Portal](https://portal.mantu.com) and https://docs.mantu.com/portal plus myportal and [Mantu Portal](https://portal.mantu.com).'
    )
  })
})
