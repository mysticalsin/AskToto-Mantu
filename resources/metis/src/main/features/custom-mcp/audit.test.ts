import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import type { ConnectorConfirmCard } from '@shared/connector-confirm'
import type { CustomMcpDraftPayload } from '@shared/custom-mcp'
import { createConnectorConfirmBroker } from '../connectors'
import { auditChainTip, auditLog, auditLogPath, mainLog } from '../../logger'
import { auditSink, projectCustomMcpAudit } from './audit'
import { createCustomMcpService, type CustomMcpWire } from './custom-mcp-service'
import { readCustomMcpPolicy } from './policy'

// Default deny: the test server is admitted through an admin list.
const ADMIN_LIST = JSON.stringify({ customMcp: { servers: [{ url: 'https://mcp.example.com/mcp' }] } })
import { createCustomMcpRegistry, createMemoryCustomMcpStore } from './registry'

const key = (c: string) => c.repeat(64)
const scope = { ownerKey: key('a'), tenantKey: key('b') }
const SECRET = 'canary-secret-token-7731'
const ARG = 'canary-argument-text-5512'
const RESULT = 'canary-result-text-9086'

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

type Sink = (event: string, fields: Record<string, unknown>) => void

async function setup(
  audit: Sink | undefined,
  wireOver: Partial<CustomMcpWire> = {},
  tools: unknown[] = [readTool],
  allowed: string[] = ['search_docs']
) {
  let adminJson = ADMIN_LIST
  const secrets = new Map<string, string>()
  const wire: CustomMcpWire = {
    listTools: async () => tools,
    callTool: async () => ({ content: [{ type: 'text', text: RESULT }] }),
    ...wireOver
  }
  const realRegistry = createCustomMcpRegistry({
    currentScope: () => scope,
    store: createMemoryCustomMcpStore(),
    clearSecret: (id) => void secrets.delete(id)
  })
  // `list` can be made to throw once, to prove a throw out of the call path still writes its audit line.
  let listThrows = false
  const registry: typeof realRegistry = {
    ...realRegistry,
    list: async () => {
      if (listThrows) {
        listThrows = false
        throw new Error('store exploded')
      }
      return realRegistry.list()
    }
  }
  let clock = 1_000_000
  const pushed: ConnectorConfirmCard[] = []
  const broker = createConnectorConfirmBroker({
    send: (_id, state) => {
      if (state.proposalId !== null) pushed.push(state)
    },
    catalogRevision: () => 1,
    now: () => clock,
    schedule: () => () => undefined
  })
  const service = createCustomMcpService({
    registry,
    confirm: broker,
    now: () => clock,
    catalogRevision: () => 1,
    policy: () => readCustomMcpPolicy(adminJson, null),
    secrets: {
      set: (id, v) => void secrets.set(id, v),
      get: (id) => secrets.get(id) ?? '',
      has: (id) => secrets.has(id)
    },
    wire,
    scope: () => scope,
    ...(audit ? { audit: audit as never } : {})
  })
  const payload: CustomMcpDraftPayload = {
    label: 'Docs',
    transport: { kind: 'https', url: 'https://mcp.example.com/mcp' },
    auth: { type: 'bearer' },
    secret: SECRET
  }
  const d = await service.draft(payload)
  if (!d.ok) throw new Error(`draft refused ${d.error}`)
  const pending = service.requestEnable({ id: d.server.id, allowedTools: allowed, ownerWebContentsId: 7 })
  await vi.waitFor(() => expect(pushed.length).toBeGreaterThan(0))
  const card = pushed[0]
  clock += 400
  expect(
    broker.decide({
      proposalId: card.proposalId,
      nonce: card.nonce,
      argsHash: card.argsHash,
      confirm: true,
      webContentsId: 7
    })
  ).toEqual({ ok: true })
  const enabled = await pending
  if (!enabled.ok) throw new Error(`enable refused ${enabled.error}`)
  /** The owner's decision on the next card main pushes after the enable card. */
  const decideNext = async (confirm: boolean) => {
    await vi.waitFor(() => expect(pushed.length).toBeGreaterThan(1))
    const next = pushed[pushed.length - 1]
    clock += 400
    return broker.decide({
      proposalId: next.proposalId,
      nonce: next.nonce,
      argsHash: next.argsHash,
      confirm,
      webContentsId: 7
    })
  }
  return {
    service,
    id: d.server.id,
    decideNext,
    throwOnNextList: () => (listThrows = true),
    setAdmin: (j: string) => (adminJson = j)
  }
}

describe('projectCustomMcpAudit', () => {
  it('keeps only the allowlisted content-free keys and drops anything else', () => {
    const out = projectCustomMcpAudit({
      serverId: 'cmcp-aaaaaaaaaaaaaaaaaaaaaaaa',
      tool: 'search_docs',
      effect: 'read',
      outcome: 'ok',
      refusal: 'none',
      reqBytes: 12,
      respBytes: 34,
      durationMs: 5,
      transport: 'https',
      secret: SECRET,
      args: { q: ARG },
      result: RESULT,
      url: 'https://mcp.example.com/mcp'
    })
    expect(Object.keys(out).sort()).toEqual(
      ['durationMs', 'effect', 'outcome', 'refusal', 'reqBytes', 'respBytes', 'serverId', 'tool', 'transport'].sort()
    )
    expect(JSON.stringify(out)).not.toContain(SECRET)
    expect(JSON.stringify(out)).not.toContain(ARG)
  })

  it('drops values of the wrong type or shape rather than passing them through', () => {
    const out = projectCustomMcpAudit({
      serverId: { nested: RESULT },
      tool: `bad tool name ${RESULT}`,
      effect: 'read',
      outcome: 'ok',
      reqBytes: -4,
      respBytes: Number.NaN,
      durationMs: '5',
      transport: 'ftp'
    })
    expect(out).toEqual({ effect: 'read', outcome: 'ok' })
  })
})

describe('custom MCP call audit', () => {
  it('emits exactly one custom_mcp.call per call with only content-free fields', async () => {
    const lines: Array<{ event: string; fields: Record<string, unknown> }> = []
    const { service, id } = await setup((event, fields) => lines.push({ event, fields }))
    const r = await service.callTool({ id, tool: 'search_docs', args: { q: ARG } })
    expect(r.ok).toBe(true)
    const calls = lines.filter((l) => l.event === 'custom_mcp.call')
    expect(calls).toHaveLength(1)
    expect(lines.filter((l) => l.event !== 'custom_mcp.registry')).toHaveLength(1)
    expect(calls[0].fields).toMatchObject({
      serverId: id,
      tool: 'search_docs',
      effect: 'read',
      outcome: 'ok',
      transport: 'https'
    })
    expect(calls[0].fields.reqBytes).toBeGreaterThan(0)
    expect(calls[0].fields.respBytes).toBe(Buffer.byteLength(RESULT))
    expect(typeof calls[0].fields.durationMs).toBe('number')
  })

  it('records a refused call once, with a typed refusal and no content', async () => {
    const lines: Array<{ event: string; fields: Record<string, unknown> }> = []
    const { service, id } = await setup((event, fields) => lines.push({ event, fields }), {
      callTool: async () => {
        throw new Error(`boom ${SECRET} ${RESULT}`)
      }
    })
    const r = await service.callTool({ id, tool: 'search_docs', args: { q: ARG } })
    expect(r.ok).toBe(false)
    const calls = lines.filter((l) => l.event === 'custom_mcp.call')
    expect(calls).toHaveLength(1)
    // A wire failure is a failure, not a policy refusal [REVIEW-C-P2-1].
    expect(calls[0].fields.outcome).toBe('failed')
    expect(calls[0].fields.refusal).toBe('call_failed')
    expect(JSON.stringify(lines)).not.toContain(SECRET)
  })

  it('a policy refusal is outcome "refused"', async () => {
    const lines: Array<{ event: string; fields: Record<string, unknown> }> = []
    const { service, id } = await setup((event, fields) => lines.push({ event, fields }))
    expect((await service.callTool({ id, tool: 'not_enabled', args: {} })).ok).toBe(false)
    const calls = lines.filter((l) => l.event === 'custom_mcp.call')
    expect(calls).toHaveLength(1)
    expect(calls[0].fields).toMatchObject({ outcome: 'refused', refusal: 'tool_not_allowed' })
  })

  it('a cancelled approved write is outcome "uncertain" (it may have executed), not "refused" [REVIEW-C-P2-1]', async () => {
    const lines: Array<{ event: string; fields: Record<string, unknown> }> = []
    let reached = false
    const { service, id, decideNext } = await setup(
      (event, fields) => lines.push({ event, fields }),
      {
        callTool: (target) =>
          new Promise<never>((_resolve, reject) => {
            reached = true
            target.signal?.addEventListener('abort', () =>
              reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
            )
          })
      },
      [readTool, writeTool],
      ['search_docs', 'create_note']
    )
    const ac = new AbortController()
    const pending = service.callTool({
      id,
      tool: 'create_note',
      args: { text: 'hi' },
      ownerWebContentsId: 7,
      signal: ac.signal
    })
    expect(await decideNext(true)).toEqual({ ok: true })
    await vi.waitFor(() => expect(reached).toBe(true))
    ac.abort()
    expect(await pending).toEqual({ ok: false, error: 'effect_uncertain' })
    const calls = lines.filter((l) => l.event === 'custom_mcp.call')
    expect(calls).toHaveLength(1)
    expect(calls[0].fields).toMatchObject({ outcome: 'uncertain', refusal: 'effect_uncertain' })
    expect(calls[0].fields.effect).toBeDefined()
    expect(calls[0].fields.effect).not.toBe('read')
  })

  it('an owner who declines a write is "refused"', async () => {
    const lines: Array<{ event: string; fields: Record<string, unknown> }> = []
    const { service, id, decideNext } = await setup(
      (event, fields) => lines.push({ event, fields }),
      {},
      [readTool, writeTool],
      ['search_docs', 'create_note']
    )
    const pending = service.callTool({ id, tool: 'create_note', args: { text: 'hi' }, ownerWebContentsId: 7 })
    await decideNext(false)
    expect(await pending).toMatchObject({ ok: false, error: 'not_approved' })
    expect(lines.filter((l) => l.event === 'custom_mcp.call')[0].fields).toMatchObject({
      outcome: 'refused',
      refusal: 'not_approved'
    })
  })

  it('a throw out of the call path still writes exactly one audit line, as "failed" [REVIEW-C-P2-1]', async () => {
    const lines: Array<{ event: string; fields: Record<string, unknown> }> = []
    const { service, id, throwOnNextList } = await setup((event, fields) => lines.push({ event, fields }))
    const before = lines.length
    throwOnNextList()
    await expect(service.callTool({ id, tool: 'search_docs', args: { q: ARG } })).rejects.toThrow('store exploded')
    const calls = lines.slice(before).filter((l) => l.event === 'custom_mcp.call')
    expect(calls).toHaveLength(1)
    expect(calls[0].fields).toMatchObject({ outcome: 'failed', refusal: 'call_failed', tool: 'search_docs' })
    expect(JSON.stringify(lines)).not.toContain('store exploded')
  })

  it('audits the kill switch when it flips, once per flip, with a closed word [CAP-30 P3]', async () => {
    const lines: Array<{ event: string; fields: Record<string, unknown> }> = []
    const { service, setAdmin } = await setup((event, fields) => lines.push({ event, fields }))
    const flips = () =>
      lines.filter((l) => l.event === 'custom_mcp.registry' && String(l.fields.outcome).startsWith('kill_switch'))
    expect(flips()).toHaveLength(0)
    await service.list()
    expect(flips()).toHaveLength(0)

    setAdmin(JSON.stringify({ customMcp: { servers: [{ url: 'https://mcp.example.com/mcp' }], killSwitch: true } }))
    await service.list()
    await service.list()
    expect(flips().map((l) => l.fields.outcome)).toEqual(['kill_switch_on'])

    setAdmin(ADMIN_LIST)
    await service.list()
    expect(flips().map((l) => l.fields.outcome)).toEqual(['kill_switch_on', 'kill_switch_off'])
  })

  it('canary: no secret, argument or result string reaches the audit sink, the audit file or mainLog', async () => {
    const spies = (['info', 'warn', 'error', 'debug', 'log'] as const).map((m) =>
      vi.spyOn(mainLog, m).mockImplementation(() => undefined)
    )
    const { service, id } = await setup(auditSink(auditLog) as Sink)
    const before = auditChainTip().seq
    const ok = await service.callTool({ id, tool: 'search_docs', args: { q: ARG } })
    expect(ok.ok).toBe(true)
    // each call: exactly one line on the hash chain
    expect(auditChainTip().seq).toBe(before + 1)
    await service.callTool({ id, tool: 'search_docs', args: { q: ARG } })
    expect(auditChainTip().seq).toBe(before + 2)
    const text = readFileSync(auditLogPath(), 'utf8')
    const mine = text.split('\n').filter((l) => l.includes('"custom_mcp.call"'))
    expect(mine.length).toBeGreaterThanOrEqual(2)
    for (const canary of [SECRET, ARG, RESULT]) {
      expect(text).not.toContain(canary)
      for (const s of spies) expect(JSON.stringify(s.mock.calls)).not.toContain(canary)
    }
    for (const s of spies) s.mockRestore()
  })
})
