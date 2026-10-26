import { beforeEach, describe, expect, it, vi } from 'vitest'

const withMcpClient = vi.hoisted(() => vi.fn())
vi.mock('../../mcp/mcpClient', () => ({ withMcpClient }))

import { ToolListTooLargeError, ToolsCapabilityMissingError } from './session'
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

type Page = { tools: unknown[]; nextCursor?: string }
/** Drives the real wire code against a fake SDK client (no network). */
function fakeSession(pages: Page[], capabilities: unknown = { tools: {} }) {
  const cursors: Array<string | undefined> = []
  const client = {
    getServerCapabilities: () => capabilities,
    listTools: async (params: { cursor?: string } | undefined) => {
      cursors.push(params?.cursor)
      return pages[cursors.length - 1] ?? { tools: [] }
    }
  }
  withMcpClient.mockReset().mockImplementation(async (_u, _h, _t, fn) => fn(client, {}))
  return cursors
}
const tool = (n: number) => ({ name: `t${n}` })

describe('custom MCP wire pagination and capability (CAP-30 session core)', () => {
  it('follows nextCursor and concatenates pages', async () => {
    const cursors = fakeSession([
      { tools: [tool(1)], nextCursor: 'c1' },
      { tools: [tool(2)], nextCursor: 'c2' },
      { tools: [tool(3)] }
    ])
    expect(await createHttpsWire().listTools(target)).toEqual([tool(1), tool(2), tool(3)])
    expect(cursors).toEqual([undefined, 'c1', 'c2'])
  })

  it('refuses a server that keeps paginating past 10 pages', async () => {
    fakeSession(Array.from({ length: 20 }, (_, i) => ({ tools: [tool(i)], nextCursor: `c${i}` })))
    await expect(createHttpsWire().listTools(target)).rejects.toBeInstanceOf(ToolListTooLargeError)
  })

  it('exactly 10 pages is accepted', async () => {
    fakeSession(
      Array.from({ length: 10 }, (_, i) => (i < 9 ? { tools: [tool(i)], nextCursor: `c${i}` } : { tools: [tool(i)] }))
    )
    expect(await createHttpsWire().listTools(target)).toHaveLength(10)
  })

  it('refuses once the running total passes target.maxTools, without reading further pages', async () => {
    const cursors = fakeSession([
      { tools: [tool(1), tool(2)], nextCursor: 'c1' },
      { tools: [tool(3), tool(4)], nextCursor: 'c2' },
      { tools: [tool(5)] }
    ])
    await expect(createHttpsWire().listTools({ ...target, maxTools: 3 })).rejects.toBeInstanceOf(ToolListTooLargeError)
    expect(cursors).toHaveLength(2)
  })

  it('refuses a server whose initialize result lacks the tools capability', async () => {
    fakeSession([{ tools: [tool(1)] }], { resources: {} })
    await expect(createHttpsWire().listTools(target)).rejects.toBeInstanceOf(ToolsCapabilityMissingError)
    fakeSession([{ tools: [tool(1)] }], null)
    await expect(createHttpsWire().listTools(target)).rejects.toBeInstanceOf(ToolsCapabilityMissingError)
  })

  it('forwards the target signal to the session', async () => {
    fakeSession([{ tools: [] }])
    const ac = new AbortController()
    await createHttpsWire().listTools({ ...target, signal: ac.signal })
    expect(withMcpClient.mock.calls[0]![4]).toMatchObject({ signal: ac.signal })
  })
})
