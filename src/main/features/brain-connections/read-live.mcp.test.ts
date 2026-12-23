import { describe, expect, it, vi } from 'vitest'
import { readSavedBrainConnection } from './read-live'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))

describe('an Odoo connection reached through an MCP server', () => {
  it('is read over MCP, not JSON-RPC', async () => {
    const fetch = vi.fn()
    const httpsRead = vi.fn(async () => ({ ok: true, text: 'Acme: open deal' }))
    const conn = { id: 'pipedream', kind: 'odoo', endpointUrl: 'https://mcp.pipedream.net/x', tools: ['search'] }
    await readSavedBrainConnection(conn as never, 'Acme', { fetch, apiKey: 'fixture', httpsRead })
    expect(httpsRead).toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })
})
