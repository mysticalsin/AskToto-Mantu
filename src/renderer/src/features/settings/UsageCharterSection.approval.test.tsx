import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PrivacyObservationSections } from './PrivacyObservationSections'

describe('Settings, Privacy: only an approved charter text is shown', () => {
  it('does not show the unapproved French draft', () => {
    const html = renderToStaticMarkup(createElement(PrivacyObservationSections))
    expect(html).toContain('Background observation')
    expect(html).not.toContain('data-usage-charter')
    expect(html).not.toContain('Data handling')
  })
})
