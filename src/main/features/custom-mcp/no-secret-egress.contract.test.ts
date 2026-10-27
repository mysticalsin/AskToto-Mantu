/**
 * CAP-30 contract: a custom MCP secret leaves main only toward the registered host's Authorization / header
 * value. It is never in a view, the registry JSON on disk, an IPC response, a confirm card or an audit line.
 * Everything below uses a fake wire and fake ids; nothing touches a network.
 */
import type { IpcMainInvokeEvent } from 'electron'
import { describe, expect, it } from 'vitest'
import type { ConnectorConfirmCard } from '@shared/connector-confirm'
import { CUSTOM_MCP_IPC } from '@shared/custom-mcp'
import { registerCustomMcpIpc } from '../../ipc/custom-mcp-ipc'
import { createConnectorConfirmBroker } from '../connectors'
import { createCustomMcpService, type CustomMcpWire, type WireTarget } from './custom-mcp-service'
import { readCustomMcpPolicy } from './policy'

// Default deny: the test server is admitted through an admin list.
const ADMIN_LIST = JSON.stringify({ customMcp: { servers: [{ url: 'https://mcp.example.com/mcp' }] } })
import { createCustomMcpRegistry, createMemoryCustomMcpStore } from './registry'
import { createCustomMcpSecretStore } from './secret-store'

const CANARY = 'synthetic-canary-secret-9f3a7c1e'
const key = (c: string) => c.repeat(64)
const scope = { ownerKey: key('a'), tenantKey: key('b') }
const OWNER = 7

const readTool = {
  name: 'search_docs',
  description: 'Search the docs',
  annotations: { readOnlyHint: true },
  inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] }
}
const writeTool = {
  name: 'create_note',
  description: 'Create a note',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }
}

function harness() {
  let clock = 1_000_000
  const sent: unknown[] = []
  const audits: unknown[] = []
  const targets: WireTarget[] = []
  let failWith: unknown = null
  const wire: CustomMcpWire = {
    async listTools(target) {
      targets.push(target)
      if (failWith) throw failWith
      return [readTool, writeTool]
    },
    async callTool(target, _name, _args) {
      targets.push(target)
      if (failWith) throw failWith
      return { content: [{ type: 'text', text: 'done' }] }
    }
  }
  const disk = new Map<string, string>()
  const secretStore = createCustomMcpSecretStore({
    platform: 'win32',
    isPackaged: true,
    safeStorage: { isEncryptionAvailable: () => true, encryptString: (v) => Buffer.from(v) },
    backend: {
      set: (id, v) => void disk.set(id, v),
      get: (id) => disk.get(id) ?? '',
      clear: (id) => disk.delete(id) || true
    }
  })
  const memory = createMemoryCustomMcpStore()
  const store = {
    load: memory.load,
    save: async (k: string, s: unknown) => {
      sent.push({ registryJson: JSON.stringify(s) })
      await memory.save(k, s)
    }
  }
  const registry = createCustomMcpRegistry({
    currentScope: () => scope,
    store,
    clearSecret: (id) => void secretStore.clear(id),
    now: () => clock
  })
  const pushed: ConnectorConfirmCard[] = []
  const broker = createConnectorConfirmBroker({
    send: (_id, state) => {
      sent.push(state)
      if (state.proposalId !== null) pushed.push(state)
    },
    catalogRevision: () => 1,
    now: () => clock,
    schedule: () => () => undefined
  })
  const service = createCustomMcpService({
    registry,
    confirm: broker,
    catalogRevision: () => 1,
    policy: () => readCustomMcpPolicy(ADMIN_LIST, null),
    secrets: secretStore,
    wire,
    scope: () => scope,
    now: () => clock,
    audit: (event, fields) => void audits.push({ event, fields })
  })
  const handlers = new Map<string, (e: IpcMainInvokeEvent, raw: unknown) => Promise<unknown>>()
  registerCustomMcpIpc(
    { handle: (channel, fn) => void handlers.set(channel, fn as never) },
    { assertMainWindow: () => undefined, requireAuth: () => true, service, registry }
  )
  const responses: unknown[] = []
  const invoke = async (channel: string, raw?: unknown): Promise<any> => {
    const out = await handlers.get(channel)!({ sender: { id: OWNER } } as IpcMainInvokeEvent, raw)
    responses.push(out)
    return out
  }
  return {
    service,
    broker,
    pushed,
    sent,
    audits,
    disk,
    targets,
    responses,
    invoke,
    setFailure: (e: unknown) => (failWith = e),
    decideNext: async () => {
      for (let i = 0; i < 50 && pushed.length === 0; i += 1) await new Promise((r) => setTimeout(r, 5))
      const card = pushed.shift()!
      clock += 400 // the card's minimum dwell before a click counts
      return broker.decide({
        proposalId: card.proposalId,
        nonce: card.nonce,
        argsHash: card.argsHash,
        confirm: true,
        webContentsId: OWNER
      })
    }
  }
}

describe('no secret egress (CAP-30 secret store)', () => {
  it('the canary reaches only the server header; views, IPC, registry JSON, cards and audit never carry it', async () => {
    const h = harness()
    const draft = await h.invoke(CUSTOM_MCP_IPC.draft, {
      label: 'Docs',
      transport: { kind: 'https', url: 'https://mcp.example.com/mcp' },
      auth: { type: 'bearer' },
      secret: CANARY
    })
    expect(draft.ok).toBe(true)
    expect(draft.server.hasSecret).toBe(true)
    const id: string = draft.server.id
    // The secret is stored (so the contract is not vacuously true) and sent only as the configured header.
    expect(h.disk.get(id)).toBe(CANARY)
    expect(h.targets[0].headers).toEqual({ Authorization: `Bearer ${CANARY}` })

    const pending = h.invoke(CUSTOM_MCP_IPC.requestEnable, { id, allowedTools: ['search_docs', 'create_note'] })
    expect(await h.decideNext()).toEqual({ ok: true })
    expect((await pending).ok).toBe(true)

    await h.invoke(CUSTOM_MCP_IPC.list)
    await h.invoke(CUSTOM_MCP_IPC.refresh, { id })

    const write = h.service.callTool({ id, tool: 'create_note', args: { text: 'hello' }, ownerWebContentsId: OWNER })
    await h.decideNext()
    await write

    await h.invoke(CUSTOM_MCP_IPC.disable, { id })

    expect(h.audits.length).toBeGreaterThan(0)
    expect(JSON.stringify(h.responses)).not.toContain(CANARY)
    expect(JSON.stringify(h.sent)).not.toContain(CANARY) // registry JSON written to disk + every card pushed to the owner window
    expect(JSON.stringify(h.audits)).not.toContain(CANARY)
    expect(JSON.stringify(await h.service.list())).not.toContain(CANARY)
    expect(h.sent.some((s) => typeof s === 'object' && s !== null && 'registryJson' in s)).toBe(true)
  })

  it('a server or transport error that echoes the secret is not forwarded to IPC, audit or the registry', async () => {
    const h = harness()
    h.setFailure(new Error(`401 Unauthorized for Bearer ${CANARY} at https://mcp.example.com/mcp`))
    const draft = await h.invoke(CUSTOM_MCP_IPC.draft, {
      label: 'Docs',
      transport: { kind: 'https', url: 'https://mcp.example.com/mcp' },
      auth: { type: 'header', headerName: 'X-Api-Key' },
      secret: CANARY
    })
    expect(draft.ok).toBe(false)
    expect(JSON.stringify(h.responses)).not.toContain(CANARY)
    expect(JSON.stringify(h.audits)).not.toContain(CANARY)
    expect(JSON.stringify(h.sent)).not.toContain(CANARY)
    expect(JSON.stringify(h.responses)).not.toContain('mcp.example.com/mcp')
  })

  it('removing a server deletes its stored secret', async () => {
    const h = harness()
    const draft = await h.invoke(CUSTOM_MCP_IPC.draft, {
      label: 'Docs',
      transport: { kind: 'https', url: 'https://mcp.example.com/mcp' },
      auth: { type: 'bearer' },
      secret: CANARY
    })
    expect(h.disk.size).toBe(1)
    await h.invoke(CUSTOM_MCP_IPC.remove, { id: draft.server.id })
    expect(h.disk.size).toBe(0)
  })
})
