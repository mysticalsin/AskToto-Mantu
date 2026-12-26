import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AgendaView } from './AgendaView'

describe('AgendaView close affordance', () => {
  it('renders an explicit Close button when opened as a standalone popover (onClose provided)', () => {
    const html = renderToStaticMarkup(createElement(AgendaView, { onClose: vi.fn() }))
    expect(html).toContain('aria-label="Close agenda"')
    expect(html).toContain('aria-label="Refresh agenda"')
  })

  it('omits the Close button when embedded inside Settings Calendar tab (no onClose)', () => {
    const html = renderToStaticMarkup(createElement(AgendaView))
    expect(html).not.toContain('aria-label="Close agenda"')
    expect(html).toContain('aria-label="Refresh agenda"')
  })
})
