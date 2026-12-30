import { describe, expect, it } from 'vitest'
import { afterDisconnect, McpDisconnectPayloadSchema, type McpConnection } from './mcp-connections'

const row = (id: string, kind: McpConnection['kind'], connected: boolean): McpConnection => ({
  id,
  kind,
  label: id,
  endpointUrl: 'https://x.example.test/mcp',
  connected,
  tools: connected ? ['search'] : [],
  extraHeaders: {}
})
const OWN = 'c-aabbccddeeff0011'
const OTHER = 'c-bbccddeeff001122'

describe('the saved rows after Disconnect', () => {
  const rows = [row('odoo', 'odoo', true), row(OWN, 'custom', true), row(OTHER, 'custom', false)]

  it('keeps the row, switched off, and touches no other', () => {
    expect(afterDisconnect(rows, { connectionId: OWN })).toEqual([rows[0], row(OWN, 'custom', false), rows[2]])
    expect(afterDisconnect(rows, { connectionId: 'odoo' })).toEqual([row('odoo', 'odoo', false), rows[1], rows[2]])
  })

  it("takes a server of a person's own off the list when asked to, and never a named connection", () => {
    const asked = McpDisconnectPayloadSchema.parse({ connectionId: OTHER, remove: true })
    expect(afterDisconnect(rows, asked)).toEqual([rows[0], rows[1]])
    expect(afterDisconnect(rows, { connectionId: 'odoo', remove: true })).toEqual([
      row('odoo', 'odoo', false),
      rows[1],
      rows[2]
    ])
  })
})
