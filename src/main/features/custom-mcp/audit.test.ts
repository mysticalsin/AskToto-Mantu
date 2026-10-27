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

type Sink = (event: string, fields: Record<string, unknown>) => void

async function setup(audit: Sink | undefined, wireOver: Partial<CustomMcpWire> = {}) {
  const secrets = new Map<string, string>()
  const wire: CustomMcpWire = {
    listTools: async () => [readTool],
    callTool: async () => ({ content: [{ type: 'text', text: RESULT }] }),
    ...wireOver
  }
  const registry = createCustomMcpRegistry({
    currentScope: () => scope,
    store: createMemoryCustomMcpStore(),
    clearSecret: (id) => void secrets.delete(id)
  })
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
    policy: () => readCustomMcpPolicy(ADMIN_LIST, null),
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
  const pending = service.requestEnable({ id: d.server.id, allowedTools: ['search_docs'], ownerWebContentsId: 7 })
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
  return { service, id: d.server.id }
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
    expect(calls[0].fields.outcome).toBe('refused')
    expect(typeof calls[0].fields.refusal).toBe('string')
    expect(JSON.stringify(lines)).not.toContain(SECRET)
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
