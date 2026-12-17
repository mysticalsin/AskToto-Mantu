import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  USAGE_CHARTER_BLOCKS,
  USAGE_CHARTER_ORAL_PHRASE,
  USAGE_CHARTER_TITLE,
  UsageCharterSection
} from './UsageCharterSection'

describe('UsageCharterSection (Data handling)', () => {
  it('renders the official Charte d usage header, status, and all 8 compliance sections', () => {
    const raw = renderToStaticMarkup(createElement(UsageCharterSection))
    const html = raw.replaceAll('&#x27;', "'")
    expect(html).toContain('data-usage-charter="true"')
    expect(html).toContain(USAGE_CHARTER_TITLE)
    // Roles only: the charter shows on a shared screen and ships in a public repo.
    expect(html).toContain('Juridique Mantu')
    expect(html).toContain('propriétaire de la solution')
    expect(USAGE_CHARTER_BLOCKS).toHaveLength(8)
    for (const block of USAGE_CHARTER_BLOCKS) {
      expect(html).toContain(block.title)
    }
    expect(USAGE_CHARTER_ORAL_PHRASE).toContain('Métis')
    expect(USAGE_CHARTER_ORAL_PHRASE).toContain('refuser à tout moment')
    expect(html).not.toContain('\u2014')
  })
})
