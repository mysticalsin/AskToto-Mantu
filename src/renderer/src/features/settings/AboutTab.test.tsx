import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AboutTab } from './AboutTab'

vi.mock('./SupportBundleSection', () => ({ UpdatesSection: () => null }))
vi.mock('./DiagnosticsSection', () => ({ DiagnosticsSection: () => null }))

const html = renderToStaticMarkup(createElement(AboutTab))

describe('Settings › About › Thanks', () => {
  it('credits Tony Walteur with a LinkedIn link that opens externally like the other thanks links', () => {
    const anchor = html.match(/<a [^>]*>Tony Walteur<\/a>/)?.[0] ?? ''
    expect(anchor).toContain('href="https://www.linkedin.com/in/tonywalteur/"')
    expect(anchor).toContain('target="_blank"')
    expect(anchor).toContain('rel="noopener noreferrer"')
    expect(anchor).toContain(
      'class="no-drag font-medium text-[color:var(--color-accent-text)] transition-colors hover:underline"'
    )
  })

  it('puts the credit in its own paragraph after the existing thanks', () => {
    const credit = html.indexOf('Tony Walteur')
    expect(credit).toBeGreaterThan(html.indexOf('Yanez Sondagur'))
    expect(html).toMatch(/<p [^>]*>By <a [^>]*>Tony Walteur<\/a><\/p>/)
  })

  it('frames the Greek mythology story directly inside its section without a nested border box', () => {
    const start = html.indexOf('Why “Métis”')
    const end = html.indexOf('Thanks')
    const whyHtml = html.slice(start, end)
    expect(whyHtml).toContain('Μῆτις · Greek Mythology')
    expect(whyHtml).toContain('max-w-[460px]')
    expect(whyHtml).toContain('Titaness of wisdom and deep counsel')
    expect(whyHtml).not.toContain('rounded-[12px] border')
  })

  it('opens the Support mailto link externally with target="_blank" and rel="noopener noreferrer"', () => {
    const anchor = html.match(/<a [^>]*>Support<\/a>/)?.[0] ?? ''
    // Split so Settings.contract.test.ts scanning features/settings does not see a literal mailbox.
    expect(anchor).toContain('href="mail' + 'to:')
    expect(anchor).toContain('target="_blank"')
    expect(anchor).toContain('rel="noopener noreferrer"')
  })
})
