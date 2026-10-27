import { describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  shell: { openPath: vi.fn() }
}))

import type { ConnectorConfirmCard } from '@shared/connector-confirm'
import { CustomMcpAuthSchema, isEntraResourceScope } from '@shared/custom-mcp'
import { createConnectorConfirmBroker } from '../connectors'
import { createCustomMcpService, type CustomMcpWire, type WireTarget } from './custom-mcp-service'
import { createEntraBearer, type EntraTokenOutcome } from './entra-auth'
import { readCustomMcpPolicy } from './policy'
import { createCustomMcpRegistry, createMemoryCustomMcpStore } from './registry'

// Obviously fake ids only.
const API_SCOPE = 'api://00000000-0000-4000-8000-000000000001/Mcp.Read'
const HTTPS_SCOPE = 'https://mcp.example.com/Mcp.Read'
const URL_OK = 'https://mcp.example.com/mcp'
const FAKE_TOKEN = 'fake-entra-access-token-0001'
const key = (c: string) => c.repeat(64)
const scope = { ownerKey: key('a'), tenantKey: key('b') }
const admin = (block: unknown): string => JSON.stringify({ customMcp: block })

describe('CustomMcpAuthSchema entra [acceptance 1]', () => {
  it.each([
    API_SCOPE,
    HTTPS_SCOPE,
    'api://00000000-0000-4000-8000-000000000001/user_impersonation'
  ])('accepts %s', (s) => {
    expect(CustomMcpAuthSchema.safeParse({ type: 'entra', scope: s }).success).toBe(true)
    expect(isEntraResourceScope(s)).toBe(true)
  })

  it.each([
    'api://00000000-0000-4000-8000-000000000001/.default',
    'api://00000000-0000-4000-8000-000000000001/.DEFAULT',
    'https://mcp.example.com/.default',
    'https://mcp.example.com/Mcp.Read/.default',
    'api://not-a-guid/Mcp.Read',
    'api://00000000-0000-4000-8000-000000000001',
    'api://00000000-0000-4000-8000-000000000001/',
    'http://mcp.example.com/Mcp.Read',
    'https://mcp.example.com',
    'https://user:pw@mcp.example.com/Mcp.Read',
    'https://mcp.example.com/a/b',
    'https://graph.microsoft.com/Mail.Read',
    'https://login.microsoftonline.com/Mcp.Read',
    'Mail.Read',
    'Sites.Read.All',
    '',
    'api://00000000-0000-4000-8000-000000000001/Mcp.Read extra'
  ])('refuses %j', (s) => {
    expect(CustomMcpAuthSchema.safeParse({ type: 'entra', scope: s }).success).toBe(false)
    expect(isEntraResourceScope(s)).toBe(false)
  })

  it('is strict: no extra field, no secret-like field, scope required', () => {
    expect(CustomMcpAuthSchema.safeParse({ type: 'entra' }).success).toBe(false)
    expect(CustomMcpAuthSchema.safeParse({ type: 'entra', scope: API_SCOPE, token: 'x' }).success).toBe(false)
  })
})

describe('createEntraBearer [acceptance 3, 4]', () => {
  const bearer = (outcome: EntraTokenOutcome | Error) => {
    const token = vi.fn(async (_s: string) => {
      if (outcome instanceof Error) throw outcome
      return outcome
    })
    return { token, bearer: createEntraBearer({ token }) }
  }

  it('returns a bearer header for exactly the requested scope, fetched per call', async () => {
    const t = bearer({ ok: true, token: FAKE_TOKEN })
    expect(await t.bearer.headers(API_SCOPE)).toEqual({ ok: true, headers: { Authorization: `Bearer ${FAKE_TOKEN}` } })
    await t.bearer.headers(API_SCOPE)
    expect(t.token.mock.calls).toEqual([[API_SCOPE], [API_SCOPE]])
  })

  it('never asks for an invalid scope (.default, Graph) and does not call the source', async () => {
    const t = bearer({ ok: true, token: FAKE_TOKEN })
    for (const s of ['api://00000000-0000-4000-8000-000000000001/.default', 'Mail.Read', '']) {
      expect(await t.bearer.headers(s)).toEqual({ ok: false, refusal: 'invalid_input' })
    }
    expect(t.token).not.toHaveBeenCalled()
  })

  it.each([
    'interaction_required',
    'expired'
  ] as const)('%s maps to review_required with status expired', async (kind) => {
    expect(await bearer({ ok: false, kind }).bearer.headers(API_SCOPE)).toEqual({
      ok: false,
      refusal: 'review_required',
      status: 'expired'
    })
  })

  it('admin consent is review_required without the expired status; transient and a throw are call_failed', async () => {
    expect(await bearer({ ok: false, kind: 'needs_admin_consent' }).bearer.headers(API_SCOPE)).toEqual({
      ok: false,
      refusal: 'review_required'
    })
    expect(await bearer({ ok: false, kind: 'transient' }).bearer.headers(API_SCOPE)).toEqual({
      ok: false,
      refusal: 'call_failed'
    })
    const thrown = await bearer(new Error(`boom ${FAKE_TOKEN}`)).bearer.headers(API_SCOPE)
    expect(thrown).toEqual({ ok: false, refusal: 'call_failed' })
    expect(JSON.stringify(thrown)).not.toContain(FAKE_TOKEN)
  })
})

const readTool = {
  name: 'search_docs',
  description: 'Search the docs',
  annotations: { readOnlyHint: true },
  inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] }
}

function setup(adminJson: string | null) {
  let clock = 1_000_000
  let outcome: EntraTokenOutcome = { ok: true, token: FAKE_TOKEN }
  const targets: WireTarget[] = []
  const token = vi.fn(async (_s: string) => outcome)
  const wire: CustomMcpWire = {
    async listTools(target) {
      targets.push(target)
      return [readTool]
    },
    async callTool(target) {
      targets.push(target)
      return { content: [{ type: 'text', text: 'ok' }] }
    }
  }
  const secrets = new Map<string, string>()
  const audits: Array<{ event: string; fields: object }> = []
  const registry = createCustomMcpRegistry({
    currentScope: () => scope,
    store: createMemoryCustomMcpStore(),
    clearSecret: (id) => void secrets.delete(id),
    now: () => clock
  })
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
    catalogRevision: () => 1,
    policy: () => readCustomMcpPolicy(adminJson, null),
    secrets: {
      set: (id, v) => void secrets.set(id, v),
      get: (id) => secrets.get(id) ?? '',
      has: (id) => secrets.has(id)
    },
    wire,
    entra: createEntraBearer({ token }),
    audit: (event, fields) => void audits.push({ event, fields }),
    scope: () => scope,
    now: () => clock
  })
  const draft = (s = API_SCOPE, over: { secret?: string } = {}) =>
    service.draft({
      label: 'Docs',
      transport: { kind: 'https', url: URL_OK },
      auth: { type: 'entra', scope: s },
      ...over
    })
  const onboard = async () => {
    const d = await draft()
    if (!d.ok) throw new Error(`draft refused ${d.error}`)
    const pending = service.requestEnable({ id: d.server.id, ownerWebContentsId: 7 })
    await vi.waitFor(() => expect(pushed.length).toBeGreaterThan(0))
    const card = pushed[0]
    clock += 400
    await broker.decide({
      proposalId: card.proposalId,
      nonce: card.nonce,
      argsHash: card.argsHash,
      confirm: true,
      webContentsId: 7
    })
    const e = await pending
    if (!e.ok) throw new Error(`enable refused ${e.error}`)
    return { id: d.server.id, view: e.server }
  }
  const call = (id: string) => service.callTool({ id, tool: 'search_docs', args: { q: 'x' } })
  return {
    service,
    registry,
    secrets,
    audits,
    targets,
    token,
    draft,
    onboard,
    call,
    setOutcome: (o: EntraTokenOutcome) => (outcome = o),
    setAdmin: (j: string | null) => (adminJson = j)
  }
}

const listed = (scopes: string[] | undefined) => admin({ servers: [{ url: URL_OK, ...(scopes ? { scopes } : {}) }] })

describe('policy accepts an entra scope in servers[].scopes', () => {
  it('admin and user lists take api:// and https:// scopes but never .default or Graph', () => {
    expect(readCustomMcpPolicy(listed([API_SCOPE, HTTPS_SCOPE]), null).allow).toBe(true)
    expect(readCustomMcpPolicy(listed(['api://00000000-0000-4000-8000-000000000001/.default']), null).deniedRule).toBe(
      'customMcp.invalid'
    )
    expect(readCustomMcpPolicy(listed(['https://graph.microsoft.com/Mail.Read']), null).deniedRule).toBe(
      'customMcp.invalid'
    )
  })
})

describe('entra bearer in the service [acceptance 2, 3, 4]', () => {
  it('refuses a scope the policy does not list for that URL: policy_blocked customMcp.scopeNotListed', async () => {
    for (const json of [listed(undefined), listed(['Mail.Read']), listed([HTTPS_SCOPE])]) {
      const t = setup(json)
      expect(await t.draft()).toEqual({ ok: false, error: 'policy_blocked', rule: 'customMcp.scopeNotListed' })
      expect(t.targets).toHaveLength(0)
      expect(t.token).not.toHaveBeenCalled()
    }
  })

  it('a client-supplied secret is refused for entra auth', async () => {
    const t = setup(listed([API_SCOPE]))
    expect(await t.draft(API_SCOPE, { secret: 'x' })).toMatchObject({ ok: false, error: 'invalid_input' })
  })

  it('drafts, enables and calls: bearer is fetched per call and never stored, shown or audited', async () => {
    const t = setup(listed([API_SCOPE]))
    const { id, view } = await t.onboard()
    expect(view).toMatchObject({ authType: 'entra', hasSecret: false, state: 'enabled' })
    expect(t.secrets.size).toBe(0)
    const before = t.token.mock.calls.length
    expect((await t.call(id)).ok).toBe(true)
    expect((await t.call(id)).ok).toBe(true)
    expect(t.token.mock.calls.length - before).toBe(2)
    expect(t.token.mock.calls.at(-1)).toEqual([API_SCOPE])
    expect(t.targets.at(-1)?.headers).toEqual({ Authorization: `Bearer ${FAKE_TOKEN}` })

    const stored = JSON.stringify(await t.registry.get(id))
    const everything = JSON.stringify([stored, view, t.audits, await t.service.list()])
    expect(everything).not.toContain(FAKE_TOKEN)
    expect(everything).not.toContain('Bearer')
  })

  it('the draft-review tools/list carries no bearer and fetches no token before the owner confirms [REVIEW-S1213-S13-3]', async () => {
    const t = setup(listed([API_SCOPE]))
    const d = await t.draft()
    expect(d.ok).toBe(true)
    expect(t.targets).toHaveLength(1)
    expect(t.targets[0].headers).toEqual({})
    expect(t.token).not.toHaveBeenCalled()
  })

  it('a live registration re-probes (refresh) with its bearer', async () => {
    const t = setup(listed([API_SCOPE]))
    const { id } = await t.onboard()
    t.targets.length = 0
    await t.service.refresh(id)
    expect(t.targets[0]?.headers).toEqual({ Authorization: `Bearer ${FAKE_TOKEN}` })
  })

  it('interaction_required: review_required with status expired, no wire call, no failing health', async () => {
    const t = setup(listed([API_SCOPE]))
    const { id } = await t.onboard()
    t.setOutcome({ ok: false, kind: 'interaction_required' })
    const wireCalls = t.targets.length
    for (let i = 0; i < 4; i++) {
      expect(await t.call(id)).toEqual({ ok: false, error: 'review_required', status: 'expired' })
    }
    expect(t.targets.length).toBe(wireCalls)
    const reg = await t.registry.get(id)
    expect(reg?.health).not.toBe('failing')
    expect(JSON.stringify(t.audits)).not.toContain(FAKE_TOKEN)
    t.setOutcome({ ok: true, token: FAKE_TOKEN })
    expect((await t.call(id)).ok).toBe(true)
  })

  it('dropping the scope from the policy blocks a live registration at list and call', async () => {
    const t = setup(listed([API_SCOPE]))
    const { id } = await t.onboard()
    t.setAdmin(listed(['Mail.Read']))
    const l = await t.service.list()
    expect(l.ok && l.servers[0]).toMatchObject({ state: 'policy_blocked', rule: 'customMcp.scopeNotListed' })
    const tokenCalls = t.token.mock.calls.length
    expect(await t.call(id)).toMatchObject({ ok: false, error: 'policy_blocked', rule: 'customMcp.scopeNotListed' })
    expect(t.token.mock.calls.length).toBe(tokenCalls)
  })
})
