import { describe, expect, it, vi } from 'vitest'
import { createCustomMcpPreloadApi } from './custom-mcp'

describe('custom MCP preload bridge (G63-1)', () => {
  it('exposes no approval surface: no confirm, proposeCall or confirmCall; requestEnable only asks main for its card', () => {
    const { customMcp } = createCustomMcpPreloadApi({ invoke: vi.fn() })
    expect(Object.keys(customMcp).sort()).toEqual([
      'catalog',
      'disable',
      'draft',
      'draftFromCatalog',
      'list',
      'refresh',
      'remove',
      'requestEnable',
      'setResearchTools'
    ])
  })

  it('refuses a malformed catalog key before invoke', async () => {
    const invoke = vi.fn(async (_channel: string, _payload?: unknown) => ({ ok: true }))
    const { customMcp } = createCustomMcpPreloadApi({ invoke })
    expect(await customMcp.draftFromCatalog({ key: 'ZZ' })).toEqual({ ok: false, error: 'invalid_input' })
    expect(await customMcp.draftFromCatalog({ key: 'g'.repeat(24) })).toEqual({ ok: false, error: 'invalid_input' })
    expect(await customMcp.draftFromCatalog({ key: 'a'.repeat(23) })).toEqual({ ok: false, error: 'invalid_input' })
    expect(await customMcp.draftFromCatalog({ key: 'A'.repeat(24) })).toEqual({ ok: false, error: 'invalid_input' })
    const extra = { key: 'a'.repeat(24), url: 'https://x.example' } as never
    expect(await customMcp.draftFromCatalog(extra)).toEqual({ ok: false, error: 'invalid_input' })
    expect(invoke).not.toHaveBeenCalled()
    await customMcp.catalog()
    await customMcp.draftFromCatalog({ key: 'a'.repeat(24), auth: { type: 'none' } })
    expect(invoke.mock.calls.map((call) => call[0])).toEqual(['custom-mcp:catalog', 'custom-mcp:draft-from-catalog'])
  })

  it('setResearchTools sends only the id and tool names, validated', async () => {
    const invoke = vi.fn(async () => ({ ok: true }))
    const { customMcp } = createCustomMcpPreloadApi({ invoke })
    const id = `cmcp-${'a'.repeat(24)}`
    await customMcp.setResearchTools(id, ['search_docs'])
    expect(invoke).toHaveBeenCalledWith('custom-mcp:set-research-tools', { id, tools: ['search_docs'] })
    expect(await customMcp.setResearchTools('../x', [])).toEqual({ ok: false, error: 'invalid_input' })
    expect(await customMcp.setResearchTools(id, ['bad name!'])).toEqual({ ok: false, error: 'invalid_input' })
    expect(invoke).toHaveBeenCalledTimes(1)
  })

  it('requestEnable sends only the registration id and tool names, never an approval id', async () => {
    const invoke = vi.fn(async () => ({ ok: true }))
    const { customMcp } = createCustomMcpPreloadApi({ invoke })
    const id = `cmcp-${'a'.repeat(24)}`
    await customMcp.requestEnable(id, ['search_docs'])
    expect(invoke).toHaveBeenCalledWith('custom-mcp:request-enable', { id, allowedTools: ['search_docs'] })
    // A hand-built payload with extra fields (an id that "authorises") is dropped before it leaves the preload.
    const forged = { id, proposalId: 'a'.repeat(32), nonce: 'b'.repeat(64) } as never
    expect(await (customMcp.requestEnable as (...a: unknown[]) => Promise<unknown>)(forged)).toEqual({
      ok: false,
      error: 'invalid_input'
    })
  })

  it('forwards only the management channels, validated', async () => {
    const invoke = vi.fn(async () => ({ ok: true }))
    const { customMcp } = createCustomMcpPreloadApi({ invoke })
    await customMcp.list()
    await customMcp.remove(`cmcp-${'a'.repeat(24)}`)
    expect(invoke.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['custom-mcp:list', 'custom-mcp:remove'])
    expect(await customMcp.remove('../x')).toEqual({ ok: false, error: 'invalid_input' })
  })

  it('maps a rejected invoke to call_failed and does not return the thrown text', async () => {
    const invoke = vi.fn(async () => {
      throw new Error('fixture-token https://user:secret@example.invalid/mcp')
    })
    const { customMcp } = createCustomMcpPreloadApi({ invoke })
    const listed = await customMcp.list()
    const id = `cmcp-${'a'.repeat(24)}`
    const removed = await customMcp.remove(id)
    expect(listed).toEqual({ ok: false, error: 'call_failed' })
    expect(removed).toEqual({ ok: false, error: 'call_failed' })
    expect(JSON.stringify(listed)).not.toContain('fixture-token')
    expect(JSON.stringify(removed)).not.toContain('secret@')
    expect(invoke).toHaveBeenCalledTimes(2)
  })

  it('exposes validated Pipedream plug-and-play IPC methods alongside customMcp', async () => {
    const invoke = vi.fn(async () => ({ ok: true }))
    const api = createCustomMcpPreloadApi({ invoke })

    await api.pipedreamConnectApp({ appSlug: 'slack' })
    await api.pipedreamOpenAccount({ appSlug: 'notion' })
    await api.pipedreamDisconnectApp({ appSlug: 'slack' })
    await api.pipedreamCancelConnect()

    expect(invoke.mock.calls).toEqual([
      ['mcp:pipedream-connect-app', { appSlug: 'slack' }],
      ['mcp:pipedream-open-account', { appSlug: 'notion' }],
      ['mcp:pipedream-disconnect-app', { appSlug: 'slack' }],
      ['mcp:pipedream-cancel-connect', {}]
    ])

    expect(await api.pipedreamConnectApp({ appSlug: 'a' })).toEqual({ ok: false, error: 'invalid_input' })
    expect(invoke).toHaveBeenCalledTimes(4)
  })
})
