import { describe, expect, it, vi } from 'vitest'
import { createCustomMcpPreloadApi } from './custom-mcp'

describe('custom MCP preload bridge (G63-1)', () => {
  it('exposes no approval surface: no confirm, proposeCall or confirmCall', () => {
    const { customMcp } = createCustomMcpPreloadApi({ invoke: vi.fn() })
    expect(Object.keys(customMcp).sort()).toEqual(['disable', 'draft', 'list', 'refresh', 'remove'])
  })

  it('forwards only the management channels, validated', async () => {
    const invoke = vi.fn(async () => ({ ok: true }))
    const { customMcp } = createCustomMcpPreloadApi({ invoke })
    await customMcp.list()
    await customMcp.remove(`cmcp-${'a'.repeat(24)}`)
    expect(invoke.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['custom-mcp:list', 'custom-mcp:remove'])
    expect(await customMcp.remove('../x')).toEqual({ ok: false, error: 'invalid_input' })
  })
})
