import type { IpcMainInvokeEvent } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { CUSTOM_MCP_IPC, type CustomMcpCatalogEntry } from '@shared/custom-mcp'
import { registerCustomMcpIpc } from './custom-mcp-ipc'

type Handler = (event: IpcMainInvokeEvent, raw: unknown) => Promise<unknown>

const id = `cmcp-${'a'.repeat(24)}`

function setup(over: { signedIn?: boolean; mainWindow?: boolean } = {}) {
  const handlers = new Map<string, Handler>()
  const service = {
    list: vi.fn(async () => ({ ok: true, servers: [] })),
    draft: vi.fn(async () => ({ ok: true })),
    refresh: vi.fn(async () => ({ ok: true })),
    disable: vi.fn(async () => ({ ok: true })),
    remove: vi.fn(async () => ({ ok: true })),
    requestEnable: vi.fn(async () => ({ ok: true }))
  }
  const registry = { setResearchTools: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ ok: true })) }
  const catalog = {
    list: vi.fn(async (): Promise<CustomMcpCatalogEntry[]> => []),
    draft: vi.fn(async () => ({ ok: true as const, server: { id } })),
    ownServersRule: vi.fn(async (): Promise<string | null> => null)
  }
  registerCustomMcpIpc(
    { handle: (channel, handler) => void handlers.set(channel, handler as Handler) },
    {
      assertMainWindow: () => {
        if (over.mainWindow === false) throw new Error('not main window')
      },
      requireAuth: () => over.signedIn !== false,
      service: service as never,
      registry: registry as never,
      catalog
    }
  )
  const call = (channel: string, raw?: unknown) =>
    (handlers.get(channel) as Handler)({ sender: { id: 41 } } as unknown as IpcMainInvokeEvent, raw)
  return { service, registry, catalog, call, handlers }
}

describe('custom MCP IPC', () => {
  it('registers every channel', () => {
    const { handlers } = setup()
    expect([...handlers.keys()].sort()).toEqual(Object.values(CUSTOM_MCP_IPC).sort())
  })

  it('non-main window rejected before anything runs', async () => {
    const { call, service } = setup({ mainWindow: false })
    await expect(call(CUSTOM_MCP_IPC.list)).rejects.toThrow('not main window')
    expect(service.list).not.toHaveBeenCalled()
  })

  it('signed-out callers get auth_required', async () => {
    const { call, service } = setup({ signedIn: false })
    expect(await call(CUSTOM_MCP_IPC.list)).toEqual({ ok: false, error: 'auth_required' })
    expect(await call(CUSTOM_MCP_IPC.remove, { id })).toEqual({ ok: false, error: 'auth_required' })
    expect(service.list).not.toHaveBeenCalled()
  })

  it('strict payloads reject extra keys and bad ids', async () => {
    const { call, service } = setup()
    expect(await call(CUSTOM_MCP_IPC.remove, { id, extra: 1 })).toEqual({ ok: false, error: 'invalid_input' })
    expect(await call(CUSTOM_MCP_IPC.remove, { id: '../../x' })).toEqual({ ok: false, error: 'invalid_input' })
    expect(await call(CUSTOM_MCP_IPC.list, { x: 1 })).toEqual({ ok: false, error: 'invalid_input' })
    expect(
      await call(CUSTOM_MCP_IPC.draft, {
        label: 'x',
        transport: { kind: 'https', url: 'https://a.example', allow: true },
        auth: { type: 'none' }
      })
    ).toEqual({ ok: false, error: 'invalid_input' })
    expect(service.remove).not.toHaveBeenCalled()
    expect(service.draft).not.toHaveBeenCalled()
  })

  it('G63-1: no channel lets the renderer approve a write or enable a server by itself', async () => {
    const { handlers, call, service } = setup()
    const channels = [...handlers.keys()]
    // The only enable-ish channel asks main to draw its confirm card; there is no confirm / propose / approve channel.
    expect(channels.filter((c) => /confirm|propose|approve/i.test(c))).toEqual([])
    expect(Object.keys(CUSTOM_MCP_IPC).sort()).toEqual([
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
    for (const legacy of ['custom-mcp:confirm', 'custom-mcp:propose-call', 'custom-mcp:confirm-call']) {
      expect(handlers.has(legacy)).toBe(false)
    }
    expect(Object.keys(service).sort()).toEqual(['disable', 'draft', 'list', 'refresh', 'remove', 'requestEnable'])
    await call(CUSTOM_MCP_IPC.list)
  })

  it('requestEnable takes the owner window from the IPC sender, never from the payload, and rejects extra fields', async () => {
    const { call, service } = setup()
    expect(
      await call(CUSTOM_MCP_IPC.requestEnable, { id, allowedTools: ['search_docs'], ownerWebContentsId: 99 })
    ).toEqual({ ok: false, error: 'invalid_input' })
    expect(await call(CUSTOM_MCP_IPC.requestEnable, { id, proposalId: 'a'.repeat(32) })).toEqual({
      ok: false,
      error: 'invalid_input'
    })
    expect(service.requestEnable).not.toHaveBeenCalled()
    await call(CUSTOM_MCP_IPC.requestEnable, { id, allowedTools: ['search_docs'] })
    expect(service.requestEnable).toHaveBeenCalledWith({
      id,
      allowedTools: ['search_docs'],
      ownerWebContentsId: 41
    })
  })

  it('setResearchTools maps registry refusals to closed codes and stores only through the registry', async () => {
    const { call, registry } = setup()
    const set = registry.setResearchTools
    expect(await call(CUSTOM_MCP_IPC.setResearchTools, { id, tools: ['search_docs'], extra: 1 })).toEqual({
      ok: false,
      error: 'invalid_input'
    })
    expect(set).not.toHaveBeenCalled()
    expect(await call(CUSTOM_MCP_IPC.setResearchTools, { id, tools: ['search_docs'] })).toEqual({ ok: true })
    expect(set).toHaveBeenCalledWith(id, ['search_docs'])
    set.mockResolvedValueOnce({ ok: false, error: 'needs_approval' })
    expect(await call(CUSTOM_MCP_IPC.setResearchTools, { id, tools: ['create_note'] })).toEqual({
      ok: false,
      error: 'tool_not_allowed'
    })
    set.mockResolvedValueOnce({ ok: false, error: 'too_many_tools' })
    expect(await call(CUSTOM_MCP_IPC.setResearchTools, { id, tools: ['search_docs'] })).toEqual({
      ok: false,
      error: 'too_many_tools'
    })
    set.mockResolvedValueOnce({ ok: false, error: 'not_researchable' })
    expect(await call(CUSTOM_MCP_IPC.setResearchTools, { id, tools: ['list_all'] })).toEqual({
      ok: false,
      error: 'invalid_input'
    })
  })

  it('a thrown service error is replaced by a generic code, never forwarded', async () => {
    const { call, service } = setup()
    service.list.mockRejectedValueOnce(new Error('https://secret.example/path?token=abc'))
    expect(await call(CUSTOM_MCP_IPC.list)).toEqual({ ok: false, error: 'call_failed' })
  })

  it('catalog channels reject a non-main sender before the catalog runs', async () => {
    const { call, catalog } = setup({ mainWindow: false })
    await expect(call(CUSTOM_MCP_IPC.catalog)).rejects.toThrow('not main window')
    await expect(call(CUSTOM_MCP_IPC.draftFromCatalog, { key: 'a'.repeat(24) })).rejects.toThrow('not main window')
    expect(catalog.list).not.toHaveBeenCalled()
    expect(catalog.draft).not.toHaveBeenCalled()
  })

  it('catalog channels require a signed-in owner', async () => {
    const { call, catalog } = setup({ signedIn: false })
    expect(await call(CUSTOM_MCP_IPC.catalog)).toEqual({ ok: false, error: 'auth_required' })
    expect(await call(CUSTOM_MCP_IPC.draftFromCatalog, { key: 'a'.repeat(24) })).toEqual({
      ok: false,
      error: 'auth_required'
    })
    expect(catalog.list).not.toHaveBeenCalled()
    expect(catalog.draft).not.toHaveBeenCalled()
  })

  it('draft-from-catalog rejects a payload that carries a transport or url', async () => {
    const { call, catalog } = setup()
    const key = 'a'.repeat(24)
    expect(await call(CUSTOM_MCP_IPC.draftFromCatalog, { key, transport: { kind: 'https' } })).toEqual({
      ok: false,
      error: 'invalid_input'
    })
    expect(await call(CUSTOM_MCP_IPC.draftFromCatalog, { key, url: 'https://evil.example/mcp' })).toEqual({
      ok: false,
      error: 'invalid_input'
    })
    expect(catalog.draft).not.toHaveBeenCalled()
  })

  it('returns the catalog tiles and forwards only the parsed draft', async () => {
    const { call, catalog } = setup()
    const key = 'a'.repeat(24)
    const entry = { key, label: 'Acme', transport: 'https' as const, target: 'tiles.example', auth: 'choose' as const }
    catalog.list.mockResolvedValueOnce([entry])
    expect(await call(CUSTOM_MCP_IPC.catalog)).toEqual({ ok: true, entries: [entry] })
    await call(CUSTOM_MCP_IPC.draftFromCatalog, { key, auth: { type: 'none' } })
    expect(catalog.draft).toHaveBeenCalledWith({ key, auth: { type: 'none' } })
  })

  it("names the rule against a person's own servers only when the company has one", async () => {
    const { call, catalog } = setup()
    expect(await call(CUSTOM_MCP_IPC.catalog)).toEqual({ ok: true, entries: [] })
    catalog.ownServersRule.mockResolvedValueOnce('customMcp.allow')
    expect(await call(CUSTOM_MCP_IPC.catalog)).toEqual({ ok: true, entries: [], ownServersRule: 'customMcp.allow' })
  })

  it('never forwards an exception from the catalog', async () => {
    const { call, catalog } = setup()
    catalog.list.mockImplementation(() => {
      throw new Error('https://secret.example/canary-path?token=abc')
    })
    catalog.draft.mockRejectedValue(new Error('/opt/canary-pin/server sha256 leaked'))
    const listed = await call(CUSTOM_MCP_IPC.catalog)
    const drafted = await call(CUSTOM_MCP_IPC.draftFromCatalog, { key: 'ab'.repeat(12) })
    expect(listed).toEqual({ ok: false, error: 'call_failed' })
    expect(drafted).toEqual({ ok: false, error: 'call_failed' })
    const body = JSON.stringify({ listed, drafted })
    expect(body).not.toMatch(/secret\.example|canary-path|canary-pin|sha256|token/)
  })

  it('list returns what the service returns (views carry hasSecret only, by construction)', async () => {
    const { call, service } = setup()
    service.list.mockResolvedValueOnce({ ok: true, servers: [{ id, hasSecret: true }] } as never)
    expect(JSON.stringify(await call(CUSTOM_MCP_IPC.list))).not.toMatch(/secret"\s*:\s*"/)
  })
})
