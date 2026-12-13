import { describe, expect, it } from 'vitest'
import { fixtureDashboard } from '../fixture'
import { renderConnectors } from './connectors'

const CTX = { now: 1_725_000_000_000, theme: 'light' as const }

describe('renderConnectors (QA fixture)', () => {
  it('renders the connectors workspace, catalog container, add-connector modal, and export actions, no inline style=', async () => {
    const data = await fixtureDashboard()
    const html = renderConnectors(data, CTX)
    expect(html).toContain('No connectors yet.')
    expect(html).toContain('Connect a CRM, a work tool or an MCP server')
    expect(html).toContain('data-connectors-list')
    expect(html).toContain('data-connectors-catalog')
    expect(html).toContain('data-connector-modal')
    expect(html).toContain('table=integrations')
    expect(html).toContain('>Connectors<')
    expect(html).not.toContain('style="')
  })
})
