import { describe, expect, it, vi } from 'vitest'
import { ODOO_MCP_IPC } from '@shared/odoo-mcp'
import { createOdooMcpPreloadApi } from './odoo-mcp'

const SECRET = 'super-secret-odoo-key'
const INPUT = {
  baseUrl: 'https://mycompany.example.com',
  database: 'mycompany',
  login: 'demo',
  credential: SECRET
}

describe('odoo MCP preload', () => {
  it('exposes the hub methods and refuses a malformed connect before invoke', async () => {
    const invoke = vi.fn(async () => ({ ok: true }))
    const { odooMcp } = createOdooMcpPreloadApi({ invoke })
    expect(Object.keys(odooMcp).sort()).toEqual(['call', 'catalog', 'connect', 'disconnect', 'status', 'test'])
    expect(await odooMcp.connect({ ...INPUT, token: SECRET } as never)).toEqual({
      ok: false,
      error: { code: 'invalid_input', message: 'That connection could not be read.' }
    })
    expect(invoke).not.toHaveBeenCalled()
    await odooMcp.connect(INPUT)
    expect(invoke).toHaveBeenCalledWith(ODOO_MCP_IPC.connect, INPUT)
  })

  it('does not send a credential on a tool call, and hides an invoke rejection', async () => {
    const invoke = vi.fn(async (_channel: string, payload: unknown) => payload)
    const { odooMcp } = createOdooMcpPreloadApi({ invoke })
    expect(await odooMcp.call({ opId: 'odoo.common.version', credential: SECRET } as never)).toEqual({
      ok: false,
      error: { code: 'invalid_input', message: 'That connection could not be read.' }
    })
    expect(invoke).not.toHaveBeenCalled()
    await odooMcp.catalog()
    expect(invoke).toHaveBeenCalledWith(ODOO_MCP_IPC.catalog, {})

    const throwing = createOdooMcpPreloadApi({
      invoke: vi.fn(async () => { throw new Error(`bridge ${SECRET}`) })
    }).odooMcp
    const hidden = await throwing.status()
    expect(JSON.stringify(hidden)).not.toContain(SECRET)
    expect(hidden).toEqual({
      ok: false,
      error: { code: 'invalid_input', message: 'That connection could not be read.' }
    })
  })
})
