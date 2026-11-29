import { describe, expect, it } from 'vitest'
import { McpConnectionKindSchema } from './mcp-connections'
import {
  ODOO_HUB_CATALOG,
  ODOO_MCP_IPC,
  OdooCallPayloadSchema,
  OdooConnectPayloadSchema,
  OdooObjectArgsSchema
} from './odoo-mcp'

const SECRET = 'super-secret-odoo-key'

describe('Odoo MCP hub catalog', () => {
  it('is a first-party hub entry with reads and confirmed writes, and no host or secret', () => {
    expect(ODOO_HUB_CATALOG).toMatchObject({
      id: 'odoo',
      label: 'Odoo',
      transport: 'jsonrpc',
      auth: 'credential',
      adminListed: true,
      userConnectable: true
    })
    const effects = ODOO_HUB_CATALOG.operations.map((op) => op.effect)
    expect(effects).toContain('read')
    expect(effects).toContain('write')
    expect(ODOO_HUB_CATALOG.operations.filter((op) => op.effect === 'write').map((op) => op.effectClass)).toEqual([
      'irreversible_write',
      'irreversible_write',
      'irreversible_write'
    ])
    const json = JSON.stringify(ODOO_HUB_CATALOG)
    expect(json).not.toContain('http')
    expect(json).not.toContain(SECRET)
    expect(json).not.toContain('password')
  })

  it('stays off the bearer MCP connection enum so the old save path cannot treat it as a remote MCP server', () => {
    expect(McpConnectionKindSchema.safeParse('odoo').success).toBe(false)
    expect(Object.values(ODOO_MCP_IPC).every((channel) => channel.startsWith('odoo-mcp:'))).toBe(true)
  })

  it('rejects a connect payload that adds a field, and a call payload that carries a credential', () => {
    expect(
      OdooConnectPayloadSchema.safeParse({
        baseUrl: 'https://mycompany.example.com',
        database: 'mycompany',
        login: 'demo',
        credential: SECRET,
        token: SECRET
      }).success
    ).toBe(false)
    expect(OdooConnectPayloadSchema.safeParse({ baseUrl: 'https://mycompany.example.com' }).success).toBe(false)
    expect(
      OdooCallPayloadSchema.safeParse({
        opId: 'odoo.object.create',
        args: { model: 'res.partner' },
        credential: SECRET
      }).success
    ).toBe(false)
    expect(OdooObjectArgsSchema.safeParse({ model: 'Res.Partner' }).success).toBe(false)
    expect(OdooObjectArgsSchema.safeParse({ model: 'res.partner', values: { name: { nested: true } } }).success).toBe(
      false
    )
    expect(OdooObjectArgsSchema.safeParse({ model: 'res.partner', limit: 81 }).success).toBe(false)
    expect(OdooObjectArgsSchema.safeParse({ model: 'res.partner', ids: [0] }).success).toBe(false)
  })
})
