import { beforeEach, describe, expect, it, vi } from 'vitest'

const withMcpClient = vi.hoisted(() => vi.fn())
vi.mock('../../mcp/mcpClient', () => ({ withMcpClient }))

import { CALL_RESPONSE_MAX_BYTES, LIST_RESPONSE_MAX_BYTES, createHttpsWire } from './wire'

const target = { url: 'https://mcp.example.com/mcp', headers: {}, guard: () => null }

describe('custom MCP wire byte caps (G63-4)', () => {
  beforeEach(() => withMcpClient.mockReset().mockResolvedValue([]))

  it('tools/list runs under a 1 MiB response cap, with the address guard still attached', async () => {
    await createHttpsWire().listTools(target)
    expect(LIST_RESPONSE_MAX_BYTES).toBe(1024 * 1024)
    expect(withMcpClient.mock.calls[0]![4]).toEqual({
      addressGuard: target.guard,
      maxResponseBytes: LIST_RESPONSE_MAX_BYTES
    })
  })

  it('tools/call runs under a 512 KiB response cap, with the address guard still attached', async () => {
    await createHttpsWire().callTool(target, 'create_note', {})
    expect(CALL_RESPONSE_MAX_BYTES).toBe(512 * 1024)
    expect(withMcpClient.mock.calls[0]![4]).toEqual({
      addressGuard: target.guard,
      maxResponseBytes: CALL_RESPONSE_MAX_BYTES
    })
  })
})
