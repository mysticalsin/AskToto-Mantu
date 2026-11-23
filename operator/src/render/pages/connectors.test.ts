import { describe, expect, it } from 'vitest'
import { fixtureDashboard } from '../fixture'
import { renderConnectors } from './connectors'

const CTX = { now: 1_725_000_000_000, theme: 'light' as const }

describe('renderConnectors (QA fixture)', () => {
  it('renders catalog tiles, the catalog JSON, and a hidden test drawer', async () => {
    const data = await fixtureDashboard()
    const html = renderConnectors(data, CTX)
    expect(html).toContain('>Connectors<')
    expect(html).toContain('data-catalog-tile="odoo"')
    expect(html).toContain('data-catalog-tile="github"')
    expect(html).toContain('data-catalog-tile="slack"')
    expect(html).toContain('data-catalog-tile="gitlab"')
    expect(html).toContain('id="connector-catalog"')
    expect(html).toContain('id="connection-drawer"')
    expect(html).toContain('id="connection-drawer-save"')
    expect(html).toMatch(/catalog-tile-needs-oauth" data-catalog-tile="[^"]+" data-inert/)
    expect(html).not.toContain('catalog-tile-connected')
    expect(html).not.toContain('style="')
  })
})
