import { describe, expect, it, vi } from 'vitest'
import { createMcpPushTransport } from '../connectors'
import { readSavedBrainConnection } from './read-live'

const sent = vi.hoisted(() => vi.fn(async () => ({ ok: true })))
vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('../../mcp/mcpClient', () => ({ pushToMcp: sent, connectMcp: vi.fn() }))
vi.mock('../../mcp/mcpSecrets', () => ({ getMcpApiKey: () => 'fixture' }))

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

describe('a saved connection with a plain http address on another computer', () => {
  it('sends nothing and says what to change', async () => {
    const row = {
      id: 'bidstack',
      kind: 'bidstack',
      label: 'Polo',
      endpointUrl: 'http://192.0.2.10/mcp',
      extraHeaders: {}
    }
    const result = await createMcpPushTransport(row as never)('search', {}, undefined)
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('Use an https server address') })
    expect(sent).not.toHaveBeenCalled()
  })
})
