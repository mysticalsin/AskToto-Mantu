import type { IpcMainInvokeEvent } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { CUSTOM_MCP_IPC } from '@shared/custom-mcp'
import { registerCustomMcpIpc } from './custom-mcp-ipc'

type Handler = (event: IpcMainInvokeEvent, raw: unknown) => Promise<unknown>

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
  registerCustomMcpIpc(
    { handle: (channel, handler) => void handlers.set(channel, handler as Handler) },
    {
      assertMainWindow: () => {
        if (over.mainWindow === false) throw new Error('not main window')
      },
      requireAuth: () => over.signedIn !== false,
      service: service as never,
      registry: registry as never
    }
  )
  const call = (channel: string, raw?: unknown) =>
    (handlers.get(channel) as Handler)({ sender: { id: 41 } } as unknown as IpcMainInvokeEvent, raw)
  return { service, registry, call, handlers }
}

const id = `cmcp-${'a'.repeat(24)}`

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
      'disable',
      'draft',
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

  it('list returns what the service returns (views carry hasSecret only, by construction)', async () => {
    const { call, service } = setup()
    service.list.mockResolvedValueOnce({ ok: true, servers: [{ id, hasSecret: true }] } as never)
    expect(JSON.stringify(await call(CUSTOM_MCP_IPC.list))).not.toMatch(/secret"\s*:\s*"/)
  })
})
