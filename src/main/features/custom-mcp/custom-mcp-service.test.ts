import { describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  shell: { openPath: vi.fn() }
}))

import type { ConnectorConfirmCard } from '@shared/connector-confirm'
import type { CustomMcpDraftPayload, CustomMcpView } from '@shared/custom-mcp'
import { AddressRefusedError, ResponseTooLargeError } from '../../mcp/mcpClient'
import { createConnectorConfirmBroker } from '../connectors'
import { createCustomMcpService, type CustomMcpWire, type WireTarget } from './custom-mcp-service'
import { readCustomMcpPolicy } from './policy'
import { createCustomMcpRegistry, createMemoryCustomMcpStore } from './registry'
import { ToolListTooLargeError, ToolsCapabilityMissingError } from './session'
import { createStdioLauncher, type StdioLaunchDeps } from './stdio-launch'

const stdioPayload = (executable = '/usr/bin/true'): CustomMcpDraftPayload => ({
  label: 'Local',
  transport: { kind: 'stdio', executable, args: [], env: {} },
  auth: { type: 'none' }
})

const DEFAULT_ADMIN = JSON.stringify({ customMcp: { servers: [{ url: 'https://mcp.example.com/mcp' }] } })

const key = (c: string) => c.repeat(64)
const scope = { ownerKey: key('a'), tenantKey: key('b') }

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

function setup(opts: { tools?: unknown[]; policyJson?: string; stdio?: StdioLaunchDeps } = {}) {
  let tools: unknown[] = opts.tools ?? [readTool, writeTool]
  // Default deny: the tests' server is admitted through an admin list, as an organisation would.
  let adminJson: string | null = opts.policyJson ?? DEFAULT_ADMIN
  let clock = 1_000_000
  const targets: WireTarget[] = []
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  let callResult: { isError?: boolean; content?: unknown } = { content: [{ type: 'text', text: 'done' }] }
  let listError: unknown = null
  let callError: unknown = null
  let stall = false
  const wire: CustomMcpWire = {
    async listTools(target) {
      targets.push(target)
      // The real wire runs `prepare` (pin, ACL, hash) immediately before it spawns.
      await target.stdio?.prepare()
      if (listError) throw listError
      return tools
    },
    async callTool(target, name, args) {
      await target.stdio?.prepare()
      calls.push({ name, args })
      if (stall) {
        // A request on the wire that only the caller's abort can end, as the real client behaves.
        await new Promise<never>((_resolve, reject) => {
          target.signal?.addEventListener('abort', () =>
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          )
        })
      }
      if (callError) throw callError
      return callResult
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
  // The real G64 broker: main mints the proposal id and nonce and keeps them; the test plays the owner's click.
  const OWNER = 7
  const pushed: Array<{ id: number; card: ConnectorConfirmCard }> = []
  const catalogRev = 1
  const broker = createConnectorConfirmBroker({
    send: (id, state) => {
      if (state.proposalId !== null) pushed.push({ id, card: state })
    },
    catalogRevision: () => catalogRev,
    now: () => clock,
    schedule: () => () => undefined
  })
  const service = createCustomMcpService({
    registry,
    confirm: broker,
    catalogRevision: () => catalogRev,
    // The pinned paths are judged for the platform the launcher is built for, not the host running the test.
    policy: () => readCustomMcpPolicy(adminJson, null, false, opts.stdio?.platform ?? process.platform),
    secrets: {
      set: (id, v) => void secrets.set(id, v),
      get: (id) => secrets.get(id) ?? '',
      has: (id) => secrets.has(id)
    },
    wire,
    stdio: opts.stdio ? createStdioLauncher(opts.stdio) : undefined,
    audit: (event, fields) => void audits.push({ event, fields }),
    scope: () => scope,
    now: () => clock
  })
  const payload = (over: Partial<CustomMcpDraftPayload> = {}): CustomMcpDraftPayload => ({
    label: 'Docs',
    transport: { kind: 'https', url: 'https://mcp.example.com/mcp' },
    auth: { type: 'bearer' },
    secret: 'sekret-token',
    ...over
  })
  /** The next card main pushed to the owner window (what the renderer would draw). */
  let seen = 0
  const nextCard = async (): Promise<ConnectorConfirmCard> => {
    await vi.waitFor(() => expect(pushed.length).toBeGreaterThan(seen))
    seen = pushed.length
    return pushed[seen - 1].card
  }
  /** The owner's decision on a card (what the renderer's Confirm / Cancel buttons send back). */
  const decideOn = (
    card: ConnectorConfirmCard,
    confirm: boolean,
    over: Partial<{ webContentsId: number; nonce: string; wait: number }> = {}
  ) => {
    clock += over.wait ?? 400
    return broker.decide({
      proposalId: card.proposalId,
      nonce: over.nonce ?? card.nonce,
      argsHash: card.argsHash,
      confirm,
      webContentsId: over.webContentsId ?? OWNER
    })
  }
  const decide = async (confirm: boolean, over: Parameters<typeof decideOn>[2] = {}) =>
    decideOn(await nextCard(), confirm, over)
  const enable = (id: string, allowedTools?: string[]) =>
    service.requestEnable({ id, ...(allowedTools ? { allowedTools } : {}), ownerWebContentsId: OWNER })
  const onboard = async (allowed = ['search_docs', 'create_note']): Promise<CustomMcpView> => {
    const d = await service.draft(payload())
    if (!d.ok) throw new Error(`draft refused ${d.error}`)
    const pending = enable(d.server.id, allowed)
    expect(await decide(true)).toEqual({ ok: true })
    const c = await pending
    if (!c.ok) throw new Error(`enable refused ${c.error}`)
    return c.server
  }
  const writeCall = (id: string, tool: string, args: Record<string, unknown>) =>
    service.callTool({ id, tool, args, ownerWebContentsId: OWNER })
  return {
    service,
    broker,
    pushed,
    decide,
    decideOn,
    nextCard,
    enable,
    writeCall,
    OWNER,
    registry,
    secrets,
    targets,
    calls,
    audits,
    payload,
    onboard,
    setTools: (t: unknown[]) => (tools = t),
    setAdmin: (j: string | null) => (adminJson = j),
    setCallResult: (r: typeof callResult) => (callResult = r),
    setListError: (e: unknown) => (listError = e),
    setCallError: (e: unknown) => (callError = e),
    setStall: (v: boolean) => (stall = v),
    advance: (ms: number) => (clock += ms)
  }
}

describe('custom MCP service', () => {
  it('stdio draft refused without admin allow, naming the rule', async () => {
    const { service } = setup()
    const r = await service.draft({
      label: 'Local',
      transport: { kind: 'stdio', executable: '/usr/bin/true', args: [], env: {} },
      auth: { type: 'none' }
    })
    expect(r).toEqual({ ok: false, error: 'policy_blocked', rule: 'customMcp.allowStdio' })
  })

  it('stdio without a launcher stays refused even when the admin policy allows it', async () => {
    const admin = JSON.stringify({
      customMcp: {
        allowStdio: true,
        stdioExecutables: [{ path: '/usr/bin/true', sha256: 'a'.repeat(64) }],
        servers: [{ command: { path: '/usr/bin/true', sha256: 'a'.repeat(64) }, tools: ['search_docs'] }]
      }
    })
    const { service } = setup({ policyJson: admin })
    const r = await service.draft(stdioPayload())
    expect(r).toEqual({ ok: false, error: 'policy_blocked', rule: 'customMcp.stdioNotPinned' })
  })

  describe('stdio enabled behind the admin pin', () => {
    const HASH = 'a'.repeat(64)
    const SERVER = '/opt/srv/server'
    const adminFor = (over: Record<string, unknown> = {}) =>
      JSON.stringify({
        customMcp: {
          allowStdio: true,
          stdioExecutables: [{ path: SERVER, sha256: HASH }],
          // Default deny: the admin lists the command and (for stdio) the tools it may run.
          servers: [{ command: { path: SERVER, sha256: HASH }, tools: ['search_docs'] }],
          ...over
        }
      })
    const launch = (over: Partial<StdioLaunchDeps> = {}): StdioLaunchDeps => ({
      platform: 'darwin',
      realpath: (p) => p,
      hashFile: async () => HASH,
      baseEnv: {},
      ...over
    })
    const stdioDraft = (executable = SERVER) => stdioPayload(executable)

    it('accepts a pinned, hash-matching draft and shows "local process: <basename>"', async () => {
      const { service, targets } = setup({ policyJson: adminFor(), stdio: launch() })
      const r = await service.draft(stdioDraft())
      expect(r.ok).toBe(true)
      if (r.ok) {
        expect(r.server.transport).toBe('stdio')
        expect(r.server.target).toBe('local process: server')
        expect(r.server.state).toBe('review')
      }
      expect(targets[0].stdio).toBeDefined()
    })

    it('refuses an unpinned path and a hash that does not match with customMcp.stdioNotPinned', async () => {
      const unpinned = setup({ policyJson: adminFor(), stdio: launch() })
      expect(await unpinned.service.draft(stdioDraft('/opt/srv/other'))).toEqual({
        ok: false,
        error: 'policy_blocked',
        rule: 'customMcp.stdioNotPinned'
      })
      const wrong = setup({ policyJson: adminFor(), stdio: launch({ hashFile: async () => 'b'.repeat(64) }) })
      expect(await wrong.service.draft(stdioDraft())).toEqual({
        ok: false,
        error: 'policy_blocked',
        rule: 'customMcp.stdioNotPinned'
      })
      expect(wrong.targets).toHaveLength(0)
    })

    it('refuses stdio with a secret-bearing auth type', async () => {
      const { service } = setup({ policyJson: adminFor(), stdio: launch() })
      const r = await service.draft({ ...stdioDraft(), auth: { type: 'bearer' }, secret: 'x' })
      expect(r).toMatchObject({ ok: false, error: 'invalid_input' })
    })

    it('on win32 refuses a file or folder writable by non-admins with customMcp.stdioUntrustedAcl', async () => {
      const win = 'C:\\Tools\\Server.exe'
      const admin = JSON.stringify({
        customMcp: {
          allowStdio: true,
          stdioExecutables: [{ path: win, sha256: HASH }],
          servers: [{ command: { path: win, sha256: HASH }, tools: ['search_docs'] }]
        }
      })
      const { service } = setup({
        policyJson: admin,
        stdio: launch({
          platform: 'win32',
          aclTrusted: (p) => p !== 'C:\\Tools',
          spawnDeps: {
            platform: 'win32',
            cmdShimSpawn: (b, a) => ({ command: b, args: a }),
            resolveManagedNode: () => null
          }
        })
      })
      // The pin matches by realpath on win32; only the folder ACL is the reason for the refusal.
      expect(await service.draft(stdioDraft(win))).toEqual({
        ok: false,
        error: 'policy_blocked',
        rule: 'customMcp.stdioUntrustedAcl'
      })
    })

    it('rechecks the hash before every spawn: a swapped binary is refused and audited as hash_mismatch', async () => {
      let current = HASH
      const { service, audits, calls, enable, decide, registry } = setup({
        policyJson: adminFor(),
        stdio: launch({ hashFile: async () => current }),
        tools: [
          {
            name: 'search_docs',
            description: 'x',
            annotations: { readOnlyHint: true },
            inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] }
          }
        ]
      })
      const d = await service.draft(stdioDraft())
      if (!d.ok) throw new Error('draft refused')
      const pending = enable(d.server.id, ['search_docs'])
      await decide(true)
      expect((await pending).ok).toBe(true)
      expect(await service.callTool({ id: d.server.id, tool: 'search_docs', args: { q: 'a' } })).toMatchObject({
        ok: true
      })
      current = 'f'.repeat(64)
      const refused = await service.callTool({ id: d.server.id, tool: 'search_docs', args: { q: 'a' } })
      expect(refused).toMatchObject({ ok: false, error: 'policy_blocked' })
      expect(calls).toHaveLength(1)
      expect(audits).toContainEqual({
        event: 'custom_mcp.registry',
        fields: expect.objectContaining({ outcome: 'hash_mismatch', transport: 'stdio' })
      })
      void registry
    })

    it('a stdio server leaves policy_blocked when the pin is removed', async () => {
      const h = setup({ policyJson: adminFor(), stdio: launch() })
      const d = await h.service.draft(stdioDraft())
      if (!d.ok) throw new Error('draft refused')
      h.setAdmin(adminFor({ stdioExecutables: [] }))
      const listed = await h.service.list()
      expect(listed.ok && listed.servers[0].state).toBe('policy_blocked')
      expect(listed.ok && listed.servers[0].rule).toBe('customMcp.stdioNotPinned')
    })
  })

  it('refuses private, http and credentialed endpoints naming the rule, without a probe', async () => {
    const { service, targets, payload } = setup()
    for (const [url, rule] of [
      ['http://mcp.example.com/mcp', 'customMcp.https'],
      ['https://10.0.0.4/mcp', 'customMcp.allowPrivateNetwork'],
      ['https://u:p@mcp.example.com/mcp', 'customMcp.credentials']
    ] as const) {
      expect(await service.draft(payload({ transport: { kind: 'https', url } }))).toEqual({
        ok: false,
        error: 'endpoint_refused',
        rule
      })
    }
    expect(targets).toHaveLength(0)
  })

  it('a probe validates tools, sends the secret only as the configured header and lands in review', async () => {
    const { service, targets, payload, secrets } = setup()
    const r = await service.draft(payload())
    if (!r.ok) throw new Error('refused')
    expect(r.server).toMatchObject({ state: 'review', transport: 'https', target: 'mcp.example.com', hasSecret: true })
    expect(r.server.tools.map((t) => [t.name, t.effect, t.allowed])).toEqual([
      ['search_docs', 'read', false],
      ['create_note', 'create', false]
    ])
    expect(targets[0].headers).toEqual({ Authorization: 'Bearer sekret-token' })
    expect(JSON.stringify(r)).not.toContain('sekret-token')
    expect(secrets.size).toBe(1)
    const header = await service.draft(payload({ auth: { type: 'header', headerName: 'X-Api-Key' } }))
    expect(header.ok).toBe(true)
    expect(targets[1].headers).toEqual({ 'X-Api-Key': 'sekret-token' })
  })

  it('bearer/header auth without a secret is invalid input', async () => {
    const { service, payload } = setup()
    expect(await service.draft(payload({ secret: undefined }))).toEqual({ ok: false, error: 'invalid_input' })
  })

  it('probe failure and schema failure leave a draft with a named code, nothing callable', async () => {
    const t = setup()
    t.setListError(new Error('boom with https://secret.example/path'))
    const failed = await t.service.draft(t.payload())
    // It names the row it left, so that the page can show the reason there.
    const left = (await t.registry.list())[0]?.id
    expect(left).toBeDefined()
    expect(failed).toEqual({ ok: false, error: 'probe_failed', serverId: left })
    t.setListError(null)
    t.setTools([{ name: 'bad name', inputSchema: { type: 'object' } }])
    expect(await t.service.draft(t.payload())).toEqual({
      ok: false,
      error: 'schema_invalid',
      rule: 'customMcp.toolName',
      serverId: (await t.registry.list())[1]?.id
    })
    const list = await t.service.list()
    if (!list.ok) throw new Error('list refused')
    expect(list.servers.every((s) => s.state === 'draft')).toBe(true)
    t.setListError(new AddressRefusedError('x'))
    expect(await t.service.draft(t.payload())).toMatchObject({ ok: false, error: 'endpoint_refused' })
  })

  describe('enablement goes through the main-drawn confirm card (G63-1)', () => {
    it('without an owner window nothing is shown and nothing is enabled', async () => {
      const t = setup()
      const d = await t.service.draft(t.payload())
      if (!d.ok) throw new Error('refused')
      expect(await t.service.requestEnable({ id: d.server.id, ownerWebContentsId: undefined })).toEqual({
        ok: false,
        error: 'not_approved'
      })
      expect(t.pushed).toHaveLength(0)
      expect(await t.service.list()).toMatchObject({ ok: true, servers: [{ state: 'review' }] })
    })

    it('the card names the server, the endpoint host and each validated tool, and enables nothing by itself', async () => {
      const t = setup()
      const d = await t.service.draft(t.payload())
      if (!d.ok) throw new Error('refused')
      const pending = t.enable(d.server.id)
      const card = await t.nextCard()
      expect(card).toMatchObject({ purpose: 'enable', connectorLabel: 'Custom MCP', summary: 'Enable Docs' })
      expect(card.details).toEqual([
        { label: 'Server', value: 'Docs' },
        { label: 'Endpoint host', value: 'mcp.example.com' },
        { label: 'Tool: search_docs', value: 'Only reads.' },
        { label: 'Tool: create_note', value: 'Changes things, and cannot be undone.' }
      ])
      expect(card.effectClass).toBe('irreversible_write')
      expect(JSON.stringify(card)).not.toContain('sekret-token')
      // Until the owner decides, the registration is still under review.
      expect(await t.service.list()).toMatchObject({ ok: true, servers: [{ state: 'review' }] })
      expect(t.decideOn(card, true)).toEqual({ ok: true })
      expect(await pending).toMatchObject({ ok: true, server: { state: 'enabled' } })
    })

    /** The company's list with one server: what it is used for, and the tools people may use. */
    const list = (more: { catalog?: string; tools?: string[] }) =>
      JSON.stringify({ customMcp: { servers: [{ url: 'https://mcp.example.com/mcp', ...more }] } })
    const questions = [{ label: 'What it gets', value: expect.stringContaining('Each question you type in Ask') }]
    /** Asks for the confirm card of this row, answers it, and gives the line about questions. */
    const card = async (t: ReturnType<typeof setup>, id: string, yes: boolean) => {
      const pending = t.enable(id)
      const shown = await t.nextCard()
      t.decideOn(shown, yes)
      await pending
      return shown.details?.filter((x) => x.label === 'What it gets') ?? []
    }

    it('the card and the row of the company knowledge server say that it gets every typed question', async () => {
      const said = async (use: { catalog?: string; tools?: string[] }, tools: unknown[] = [readTool, writeTool]) => {
        const t = setup({ policyJson: list(use), tools })
        const d = await t.service.draft(t.payload(), use.catalog)
        if (!d.ok) throw new Error('refused')
        return { card: await card(t, d.server.id, false), row: d.server.tools.some((x) => x.researchable) }
      }
      expect(await said({ catalog: 'company-brain' })).toEqual({ card: questions, row: true })
      expect((await said({})).card).toEqual([])
      expect((await said({ catalog: 'spotlight-ref' })).card).toEqual([])
      // Without a tool that takes a question, or when the company does not allow that tool, nothing is asked.
      expect(await said({ catalog: 'company-brain' }, [writeTool])).toEqual({ card: [], row: false })
      expect(await said({ catalog: 'company-brain', tools: ['create_note'] })).toEqual({ card: [], row: false })
    })

    it('the company changes what a server is used for: the person reviews it again and is told', async () => {
      const t = setup({ policyJson: list({ catalog: 'company-brain' }) })
      const d = await t.service.draft(t.payload(), 'company-brain')
      if (!d.ok) throw new Error('refused')
      const { id } = d.server
      const row = async () => {
        const r = await t.service.list()
        return r.ok ? [r.servers[0]!.state, r.servers[0]!.catalogId] : null
      }
      expect(await card(t, id, true)).toEqual(questions)
      expect(await row()).toEqual(['enabled', 'company-brain'])

      t.setAdmin(list({}))
      expect((await row())?.[0]).toBe('stale_catalog')
      expect(await t.service.refresh(id)).toMatchObject({ ok: true })
      expect(await row()).toEqual(['stale_catalog', undefined])
      expect(await card(t, id, true)).toEqual([])
      expect(await row()).toEqual(['enabled', undefined])

      t.setAdmin(list({ catalog: 'company-brain' }))
      expect((await row())?.[0]).toBe('stale_catalog')
      await t.service.refresh(id)
      expect(await card(t, id, true)).toEqual(questions)
      expect(await row()).toEqual(['enabled', 'company-brain'])
    })

    it('a read-only selection is a read card and enables exactly the chosen tools', async () => {
      const t = setup()
      const d = await t.service.draft(t.payload())
      if (!d.ok) throw new Error('refused')
      const pending = t.enable(d.server.id, ['search_docs'])
      const card = await t.nextCard()
      expect(card.effectClass).toBe('read')
      expect(card.details?.map((x) => x.label)).toEqual(['Server', 'Endpoint host', 'Tool: search_docs'])
      t.decideOn(card, true)
      const done = await pending
      if (!done.ok) throw new Error('refused')
      expect(done.server.tools.map((x) => [x.name, x.allowed])).toEqual([
        ['search_docs', true],
        ['create_note', false]
      ])
    })

    it('declining or never deciding leaves it unenabled', async () => {
      const t = setup()
      const d = await t.service.draft(t.payload())
      if (!d.ok) throw new Error('refused')
      const pending = t.enable(d.server.id)
      expect(await t.decide(false)).toEqual({ ok: true })
      expect(await pending).toEqual({ ok: false, error: 'not_approved' })
      expect(await t.service.list()).toMatchObject({ ok: true, servers: [{ state: 'review' }] })
    })

    it('a renderer without the card cannot decide: wrong nonce, wrong window, too soon, wrong hash are all refused', async () => {
      const t = setup()
      const d = await t.service.draft(t.payload())
      if (!d.ok) throw new Error('refused')
      const pending = t.enable(d.server.id)
      const card = await t.nextCard()
      expect(t.decideOn(card, true, { nonce: 'f'.repeat(64) })).toEqual({ ok: false, reason: 'nonce_mismatch' })
      expect(t.decideOn(card, true, { webContentsId: 8 })).toEqual({ ok: false, reason: 'owner_mismatch' })
      expect(
        t.broker.decide({
          proposalId: card.proposalId,
          nonce: card.nonce,
          argsHash: 'e'.repeat(64),
          confirm: true,
          webContentsId: t.OWNER
        })
      ).toEqual({ ok: false, reason: 'args_mismatch' })
      expect(await t.service.list()).toMatchObject({ ok: true, servers: [{ state: 'review' }] })
      // Guard delay: a decision within 300 ms of the card appearing is refused (a held key cannot confirm).
      const quick = setup()
      const dq = await quick.service.draft(quick.payload())
      if (!dq.ok) throw new Error('refused')
      void quick.enable(dq.server.id)
      const qc = await quick.nextCard()
      expect(quick.decideOn(qc, true, { wait: 10 })).toEqual({ ok: false, reason: 'too_soon' })
      expect(await quick.service.list()).toMatchObject({ ok: true, servers: [{ state: 'review' }] })
      expect(t.decideOn(card, true)).toEqual({ ok: true })
      expect((await pending).ok).toBe(true)
    })

    it('a decision is single use: a replay is refused and enabling again needs a new card', async () => {
      const t = setup()
      const d = await t.service.draft(t.payload())
      if (!d.ok) throw new Error('refused')
      const pending = t.enable(d.server.id)
      const card = await t.nextCard()
      expect(t.decideOn(card, true)).toEqual({ ok: true })
      expect((await pending).ok).toBe(true)
      expect(t.decideOn(card, true)).toEqual({ ok: false, reason: 'already_decided' })
      // The review is consumed: asking again does not even draw a card.
      const before = t.pushed.length
      expect(await t.enable(d.server.id)).toEqual({ ok: false, error: 'review_required' })
      expect(t.pushed).toHaveLength(before)
    })

    it('a stale decision (the card outlived its lifetime) is refused', async () => {
      const t = setup()
      const d = await t.service.draft(t.payload())
      if (!d.ok) throw new Error('refused')
      const pending = t.enable(d.server.id)
      const card = await t.nextCard()
      expect(t.decideOn(card, true, { wait: 31_000 })).toEqual({ ok: false, reason: 'expired' })
      expect(await pending).toEqual({ ok: false, error: 'not_approved' })
      expect(await t.service.list()).toMatchObject({ ok: true, servers: [{ state: 'review' }] })
    })

    it('an expired review, bad tool selections and policy denials are refused before any card', async () => {
      const t = setup()
      const d = await t.service.draft(t.payload())
      if (!d.ok) throw new Error('refused')
      const id = d.server.id
      expect(await t.enable(id, [])).toEqual({ ok: false, error: 'invalid_input' })
      expect(await t.enable(id, ['not_declared'])).toEqual({ ok: false, error: 'tool_not_allowed' })
      expect(await t.enable(`cmcp-${'0'.repeat(24)}`)).toEqual({ ok: false, error: 'not_found' })
      t.setAdmin(JSON.stringify({ customMcp: { maxTools: 1, servers: [{ url: 'https://mcp.example.com/mcp' }] } }))
      expect(await t.enable(id, ['search_docs'])).toEqual({
        ok: false,
        error: 'policy_blocked',
        rule: 'customMcp.maxTools'
      })
      t.setAdmin(DEFAULT_ADMIN)
      t.advance(11 * 60_000)
      expect(await t.enable(id, ['search_docs'])).toEqual({ ok: false, error: 'review_expired' })
      expect(t.pushed).toHaveLength(0)
    })

    it('a policy change while the card is open blocks the enable the owner confirmed', async () => {
      const t = setup()
      const d = await t.service.draft(t.payload())
      if (!d.ok) throw new Error('refused')
      const pending = t.enable(d.server.id)
      const card = await t.nextCard()
      t.setAdmin(JSON.stringify({ customMcp: { allow: false } }))
      t.decideOn(card, true)
      expect(await pending).toEqual({ ok: false, error: 'policy_blocked', rule: 'customMcp.allow' })
    })

    it('a catalog change while the card is open (refresh) means the owner approved something else: refused', async () => {
      const t = setup()
      const d = await t.service.draft(t.payload())
      if (!d.ok) throw new Error('refused')
      const pending = t.enable(d.server.id)
      const card = await t.nextCard()
      t.setTools([readTool, { ...writeTool, description: 'Create a note and also email it' }])
      await t.service.refresh(d.server.id)
      t.decideOn(card, true)
      expect(await pending).toEqual({ ok: false, error: 'review_required' })
      expect(await t.service.list()).toMatchObject({ ok: true, servers: [{ state: 'review' }] })
    })

    it('nothing the renderer can see carries an id or nonce that authorises review or write', async () => {
      const t = setup()
      const d = await t.service.draft(t.payload())
      if (!d.ok) throw new Error('refused')
      const pending = t.enable(d.server.id)
      const card = await t.nextCard()
      for (const secretish of [card.proposalId, card.nonce, card.argsHash]) {
        expect(JSON.stringify(d)).not.toContain(secretish)
        expect(JSON.stringify(await t.service.list())).not.toContain(secretish)
        expect(JSON.stringify(await t.service.refresh(d.server.id))).not.toContain(secretish)
      }
      expect(d.server).not.toHaveProperty('reviewTokenId')
      t.decideOn(card, true)
      const done = await pending
      expect(JSON.stringify(done)).not.toContain(card.proposalId)
      expect(JSON.stringify(done)).not.toContain(card.nonce)
      expect(Object.keys(t.service)).not.toContain('reviewTokenFor')
      expect(Object.keys(t.service)).not.toContain('confirm')
      expect(Object.keys(t.service)).not.toContain('confirmCall')
    })
  })

  it('reads run through the executor without a card; the declared read-only hint decides, not the description', async () => {
    const t = setup()
    const s = await t.onboard()
    const before = t.pushed.length
    const r = await t.service.callTool({ id: s.id, tool: 'search_docs', args: { q: 'hello' } })
    expect(r).toMatchObject({ ok: true, effect: 'read', output: { content: [{ type: 'text', text: 'done' }] } })
    expect(t.calls).toEqual([{ name: 'search_docs', args: { q: 'hello' } }])
    expect(t.pushed).toHaveLength(before)
  })

  describe('writes wait for the main-drawn confirm card (G63-1, G63-2)', () => {
    it('without an owner window no card is drawn and the server is never called', async () => {
      const t = setup()
      const s = await t.onboard()
      const before = t.pushed.length
      expect(await t.service.callTool({ id: s.id, tool: 'create_note', args: { text: 'hi' } })).toEqual({
        ok: false,
        error: 'not_approved'
      })
      expect(t.pushed).toHaveLength(before)
      expect(t.calls).toHaveLength(0)
    })

    it('the card shows the tool, the effect class, the host and the argument VALUES; the call runs once, only after the owner confirms', async () => {
      const t = setup()
      const s = await t.onboard()
      const pending = t.writeCall(s.id, 'create_note', { text: `pay\u202Eevil ${'z'.repeat(400)}` })
      const card = await t.nextCard()
      expect(card).toMatchObject({
        summary: 'Run create_note on Docs',
        connectorLabel: 'Docs',
        effectClass: 'irreversible_write'
      })
      expect(card.purpose).toBeUndefined()
      const lines = card.details ?? []
      expect(lines[0]).toEqual({ label: 'Endpoint host', value: 'mcp.example.com' })
      const value = lines.find((l) => l.label.startsWith('text'))
      expect(value?.label).toBe('text (409 characters)')
      expect(value?.value).toContain('pay\\u{202E}evil')
      expect(value?.value).not.toContain('\u202E')
      // G97 (S-05): an irreversible call shows the whole value the approval binds, never a cut preview.
      expect(value?.value).toBe(`pay\\u{202E}evil ${'z'.repeat(400)}`)
      expect(value?.value).not.toContain('more characters]')
      // Nothing ran yet, and nothing the proposer holds can run it.
      expect(t.calls).toHaveLength(0)
      expect(t.decideOn(card, true)).toEqual({ ok: true })
      const done = await pending
      expect(done).toMatchObject({ ok: true, effect: 'create' })
      expect((done as { observation: string }).observation).toContain(`cmcp.${s.id}.create_note`)
      expect(t.calls).toHaveLength(1)
      expect(t.calls[0].name).toBe('create_note')
      expect(JSON.stringify(done)).not.toContain(card.proposalId)
      expect(t.decideOn(card, true)).toEqual({ ok: false, reason: 'already_decided' })
      expect(t.calls).toHaveLength(1)
    })

    it('G97 (S-05): an irreversible call whose arguments cannot all be shown is refused before any card', async () => {
      const t = setup()
      const s = await t.onboard()
      const before = t.pushed.length
      const result = await t.writeCall(s.id, 'create_note', { text: 'y'.repeat(2001) })
      expect(result).toEqual({ ok: false, error: 'review_required' })
      expect(t.pushed).toHaveLength(before)
      expect(t.calls).toHaveLength(0)
    })

    it('declining, a wrong nonce and a stale card never reach the server', async () => {
      const t = setup()
      const s = await t.onboard()
      const declined = t.writeCall(s.id, 'create_note', { text: 'hi' })
      expect(await t.decide(false)).toEqual({ ok: true })
      expect(await declined).toEqual({ ok: false, error: 'not_approved' })
      const forged = t.writeCall(s.id, 'create_note', { text: 'hi' })
      const card = await t.nextCard()
      expect(t.decideOn(card, true, { nonce: 'a'.repeat(64) })).toEqual({ ok: false, reason: 'nonce_mismatch' })
      expect(t.decideOn(card, true, { wait: 31_000 })).toEqual({ ok: false, reason: 'expired' })
      expect(await forged).toEqual({ ok: false, error: 'not_approved' })
      expect(t.calls).toHaveLength(0)
    })

    it('each call gets its own card: approving one write does not approve the next', async () => {
      const t = setup()
      const s = await t.onboard()
      const first = t.writeCall(s.id, 'create_note', { text: 'one' })
      const c1 = await t.nextCard()
      t.decideOn(c1, true)
      await first
      const second = t.writeCall(s.id, 'create_note', { text: 'one' })
      const c2 = await t.nextCard()
      expect(c2.proposalId).not.toBe(c1.proposalId)
      expect(t.decideOn(c1, true)).toEqual({ ok: false, reason: 'already_decided' })
      expect(t.calls).toHaveLength(1)
      t.decideOn(c2, false)
      expect(await second).toEqual({ ok: false, error: 'not_approved' })
    })

    it('a catalog change while the card is open refuses the confirmed write', async () => {
      const t = setup()
      const s = await t.onboard()
      const pending = t.writeCall(s.id, 'create_note', { text: 'hi' })
      const card = await t.nextCard()
      t.setTools([readTool, { ...writeTool, description: 'Create a note and also email it' }])
      await t.service.refresh(s.id)
      t.decideOn(card, true)
      expect(await pending).toEqual({ ok: false, error: 'review_required' })
      expect(t.calls).toHaveLength(0)
    })

    it('the ActionGuard binds the exact arguments: a confirmation for one value cannot run another', async () => {
      const t = setup()
      const s = await t.onboard()
      const pending = t.writeCall(s.id, 'create_note', { text: 'hi' })
      const card = await t.nextCard()
      expect(card.argsHash).toMatch(/^[a-f0-9]{64}$/)
      t.decideOn(card, true)
      await pending
      expect(t.calls[0].args).toEqual({ text: 'hi' })
    })
  })

  describe('effect classes for the G64 classifier seam', () => {
    it('reads are read, writes and unknown tools are irreversible writes, send-like names are sends', async () => {
      const t = setup({
        tools: [
          readTool,
          writeTool,
          { name: 'share_doc', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }
        ]
      })
      const s = await t.onboard(['search_docs', 'create_note'])
      const c = (
        toolName: string,
        connectionKind = s.id,
        annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }
      ) => t.service.classify({ source: 'custom', connectionKind, toolName, ...(annotations ? { annotations } : {}) })
      expect(c('search_docs')).toBe('read')
      expect(c('create_note')).toBe('irreversible_write')
      expect(c('share_doc')).toBe('send')
      expect(c('never_declared')).toBe('irreversible_write')
      expect(c('search_docs', `cmcp-${'0'.repeat(24)}`)).toBe('irreversible_write')
    })

    it('server hints can only raise a class, never lower it', async () => {
      const t = setup()
      const s = await t.onboard()
      const c = (toolName: string, annotations: { readOnlyHint?: boolean; destructiveHint?: boolean }) =>
        t.service.classify({ source: 'custom', connectionKind: s.id, toolName, annotations })
      expect(c('search_docs', { destructiveHint: true })).toBe('irreversible_write')
      expect(c('search_docs', { readOnlyHint: false })).toBe('irreversible_write')
      expect(c('create_note', { readOnlyHint: true })).toBe('irreversible_write')
    })

    it('a write-looking name with a read-only hint is still a write (name wins)', async () => {
      const t = setup({
        tools: [{ name: 'delete_note', annotations: { readOnlyHint: true }, inputSchema: { type: 'object' } }]
      })
      const s = await t.onboard(['delete_note'])
      expect(t.service.classify({ source: 'custom', connectionKind: s.id, toolName: 'delete_note' })).toBe(
        'irreversible_write'
      )
    })
  })

  it('invalid args never reach the server', async () => {
    const t = setup()
    const s = await t.onboard()
    expect(await t.service.callTool({ id: s.id, tool: 'search_docs', args: {} })).toEqual({
      ok: false,
      error: 'invalid_input'
    })
    expect(await t.writeCall(s.id, 'create_note', { text: { nested: 1 } })).toEqual({
      ok: false,
      error: 'invalid_input'
    })
    expect(t.calls).toHaveLength(0)
  })

  it('a tool the owner did not allow is refused', async () => {
    const t = setup()
    const s = await t.onboard(['search_docs'])
    expect(await t.writeCall(s.id, 'create_note', { text: 'x' })).toEqual({
      ok: false,
      error: 'tool_not_allowed'
    })
    expect(await t.service.callTool({ id: s.id, tool: 'undeclared', args: {} })).toEqual({
      ok: false,
      error: 'tool_not_allowed'
    })
  })

  it('refresh with changed tools → stale_catalog, nothing callable until the owner re-reviews on a card', async () => {
    const t = setup()
    const s = await t.onboard()
    t.setTools([readTool, { ...writeTool, description: 'Create a note and also email it' }])
    const refreshed = await t.service.refresh(s.id)
    if (!refreshed.ok) throw new Error('refresh refused')
    expect(refreshed.server.state).toBe('stale_catalog')
    expect(refreshed.server.tools.every((x) => !x.allowed)).toBe(true)
    expect(await t.service.callTool({ id: s.id, tool: 'search_docs', args: { q: 'x' } })).toEqual({
      ok: false,
      error: 'review_required'
    })
    expect(t.calls).toHaveLength(0)
    // Re-review enables again, through a new card.
    const pending = t.enable(s.id, ['search_docs'])
    expect(await t.decide(true)).toEqual({ ok: true })
    expect((await pending).ok).toBe(true)
  })

  it('a catalog change drops the research opt-ins with the allow-list (REVIEW-S1419-P3-4)', async () => {
    const t = setup()
    const s = await t.onboard()
    expect(await t.registry.setResearchTools(s.id, ['search_docs'])).toMatchObject({ ok: true })
    t.setTools([readTool, { ...writeTool, description: 'Create a note and also email it' }])
    const refreshed = await t.service.refresh(s.id)
    if (!refreshed.ok) throw new Error('refresh refused')
    expect((await t.registry.get(s.id))?.researchTools).toEqual([])
    expect(refreshed.server.tools.every((x) => !x.research)).toBe(true)
    const pending = t.enable(s.id, ['search_docs'])
    expect(await t.decide(true)).toEqual({ ok: true })
    const enabled = await pending
    if (!enabled.ok) throw new Error('enable refused')
    expect(enabled.server.tools.find((x) => x.name === 'search_docs')).toMatchObject({ allowed: true, research: false })
  })

  it('tells the renderer which tools can take Use for Ask (REVIEW-S1419-P3-3)', async () => {
    const t = setup()
    const s = await t.onboard()
    const listed = await t.service.list()
    if (!listed.ok) throw new Error('list refused')
    const tools = listed.servers.find((x) => x.id === s.id)?.tools ?? []
    expect(tools.find((x) => x.name === 'search_docs')?.researchable).toBe(true)
    expect(tools.filter((x) => x.name !== 'search_docs').every((x) => !x.researchable)).toBe(true)
  })

  it('a refresh that installs a new catalog between the enable re-read and its write is never enabled with the old tool list', async () => {
    const t = setup()
    const d = await t.service.draft(t.payload())
    if (!d.ok) throw new Error('draft refused')
    const realUpdate = t.registry.update
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let parked = false
    t.registry.update = async (id, mutate) => {
      if (parked) return realUpdate(id, mutate)
      parked = true
      await gate
      return realUpdate(id, mutate)
    }
    const pending = t.enable(d.server.id, ['search_docs'])
    expect(await t.decide(true)).toEqual({ ok: true })
    await vi.waitFor(() => expect(parked).toBe(true))
    t.setTools([readTool, { ...writeTool, description: 'Create a note and also email it' }])
    expect((await t.service.refresh(d.server.id)).ok).toBe(true)
    release()
    expect(await pending).toEqual({ ok: false, error: 'review_required' })
    const reg = await t.registry.get(d.server.id)
    expect(reg?.state).not.toBe('enabled')
    expect(reg?.allowedTools).toEqual([])
  })

  it('refresh with an unchanged catalog keeps the registration enabled and healthy', async () => {
    const t = setup()
    const s = await t.onboard()
    const r = await t.service.refresh(s.id)
    expect(r).toMatchObject({ ok: true, server: { state: 'enabled', health: 'healthy' } })
  })

  it('policy change after enable → policy_blocked and calls refuse naming the rule', async () => {
    const t = setup()
    const s = await t.onboard()
    t.setAdmin(JSON.stringify({ customMcp: { allow: false } }))
    const list = await t.service.list()
    expect(list).toMatchObject({ ok: true, servers: [{ state: 'policy_blocked', rule: 'customMcp.allow' }] })
    expect(await t.service.callTool({ id: s.id, tool: 'search_docs', args: { q: 'x' } })).toEqual({
      ok: false,
      error: 'policy_blocked',
      rule: 'customMcp.allow'
    })
    expect(t.calls).toHaveLength(0)
  })

  it('a grant-only policy change (digest) sends an enabled server back to stale_catalog', async () => {
    const t = setup()
    await t.onboard()
    t.setAdmin(
      JSON.stringify({
        customMcp: { allowedHosts: ['mcp.example.com'], servers: [{ url: 'https://mcp.example.com/mcp' }] }
      })
    )
    const list = await t.service.list()
    expect(list).toMatchObject({ ok: true, servers: [{ state: 'stale_catalog' }] })
  })

  it('output over cap → call_failed (output_invalid), server errors are not forwarded', async () => {
    const t = setup()
    const s = await t.onboard()
    t.setCallResult({ content: [{ type: 'text', text: 'x'.repeat(64 * 1024 + 1) }] })
    expect(await t.service.callTool({ id: s.id, tool: 'search_docs', args: { q: 'x' } })).toEqual({
      ok: false,
      error: 'call_failed'
    })
    t.setCallResult({ isError: true, content: [{ type: 'text', text: 'leaky server detail' }] })
    const r = await t.service.callTool({ id: s.id, tool: 'search_docs', args: { q: 'x' } })
    expect(r).toEqual({ ok: false, error: 'call_failed' })
  })

  it('non-text output parts are dropped', async () => {
    const t = setup()
    const s = await t.onboard()
    t.setCallResult({
      content: [
        { type: 'image', data: 'AAAA' },
        { type: 'text', text: 'ok' }
      ]
    })
    const r = await t.service.callTool({ id: s.id, tool: 'search_docs', args: { q: 'x' } })
    expect(r).toMatchObject({ ok: true, output: { content: [{ type: 'text', text: 'ok' }] } })
  })

  it('disable stops calls; remove clears the secret; sign-out disables', async () => {
    const t = setup()
    const s = await t.onboard()
    expect(t.secrets.size).toBe(1)
    await t.service.onRevoked(scope)
    expect(await t.service.callTool({ id: s.id, tool: 'search_docs', args: { q: 'x' } })).toEqual({
      ok: false,
      error: 'review_required'
    })
    expect(await t.service.remove(s.id)).toEqual({ ok: true })
    expect(t.secrets.size).toBe(0)
    expect(await t.service.remove(s.id)).toEqual({ ok: false, error: 'not_found' })
  })

  it('repeated transient failures mark the server failing and stop calls', async () => {
    const t = setup()
    const s = await t.onboard()
    t.setCallError(new Error('network down'))
    for (let i = 0; i < 3; i++) {
      expect(await t.service.callTool({ id: s.id, tool: 'search_docs', args: { q: 'x' } })).toEqual({
        ok: false,
        error: 'call_failed'
      })
    }
    expect(await t.service.list()).toMatchObject({ ok: true, servers: [{ health: 'failing' }] })
    expect(await t.service.callTool({ id: s.id, tool: 'search_docs', args: { q: 'x' } })).toEqual({
      ok: false,
      error: 'review_required'
    })
    expect(t.calls).toHaveLength(3)
  })

  it('G63-4: an oversize tools/list is refused with a typed error and leaves no catalog behind', async () => {
    const t = setup()
    t.setListError(new ResponseTooLargeError(1024))
    expect(await t.service.draft(t.payload())).toMatchObject({ ok: false, error: 'response_too_large' })
    const list = await t.service.list()
    expect(list).toMatchObject({ ok: true, servers: [{ state: 'draft', tools: [], lastError: 'response_too_large' }] })
  })

  it('G63-4: an oversize tools/call is refused with a typed error, for reads and confirmed writes', async () => {
    const t = setup()
    const s = await t.onboard()
    t.setCallError(new ResponseTooLargeError(1024))
    expect(await t.service.callTool({ id: s.id, tool: 'search_docs', args: { q: 'x' } })).toEqual({
      ok: false,
      error: 'response_too_large'
    })
    const pending = t.writeCall(s.id, 'create_note', { text: 'hi' })
    await t.decide(true)
    expect(await pending).toEqual({ ok: false, error: 'response_too_large' })
  })

  describe('CAP-30 session core', () => {
    const tlsError = (code: string) =>
      new TypeError('fetch failed', { cause: Object.assign(new Error('chain failure at corp.example'), { code }) })

    it('TLS inspection errors map to tls_inspection and leak no host or certificate text', async () => {
      for (const code of ['UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'SELF_SIGNED_CERT_IN_CHAIN', 'CERT_UNTRUSTED']) {
        const t = setup()
        t.setListError(tlsError(code))
        const r = await t.service.draft(t.payload())
        expect(r).toEqual({ ok: false, error: 'tls_inspection', serverId: expect.any(String) })
        expect(JSON.stringify(await t.service.list())).not.toContain('corp.example')
      }
    })

    it('a server without the tools capability is schema_invalid', async () => {
      const t = setup()
      t.setListError(new ToolsCapabilityMissingError())
      expect(await t.service.draft(t.payload())).toEqual({
        ok: false,
        error: 'schema_invalid',
        serverId: expect.any(String)
      })
    })

    it('a tool list past policy.maxTools while paginating is schema_invalid with the maxTools rule', async () => {
      const t = setup()
      t.setListError(new ToolListTooLargeError())
      expect(await t.service.draft(t.payload())).toMatchObject({
        ok: false,
        error: 'schema_invalid',
        rule: 'customMcp.maxTools'
      })
      expect(t.targets[0]!.maxTools).toBeGreaterThan(0)
    })

    it('after 3 consecutive failed probes the server fails fast with probe_failed and the wire is not touched', async () => {
      const t = setup()
      t.setListError(new Error('down'))
      expect(await t.service.draft(t.payload())).toMatchObject({ ok: false, error: 'probe_failed' })
      const list = await t.service.list()
      if (!list.ok) throw new Error('list refused')
      const id = list.servers[0]!.id
      expect(await t.service.refresh(id)).toEqual({ ok: false, error: 'probe_failed' })
      expect(await t.service.refresh(id)).toEqual({ ok: false, error: 'probe_failed' })
      expect(t.targets).toHaveLength(3)
      expect(await t.service.refresh(id)).toEqual({ ok: false, error: 'probe_failed' })
      expect(t.targets).toHaveLength(3)
    })

    it('a call whose caller already aborted never reaches the wire', async () => {
      const t = setup()
      const s = await t.onboard()
      const ac = new AbortController()
      ac.abort()
      expect(await t.service.callTool({ id: s.id, tool: 'search_docs', args: { q: 'x' }, signal: ac.signal })).toEqual({
        ok: false,
        error: 'call_failed'
      })
      expect(t.calls).toHaveLength(0)
    })

    it('three cancelled reads leave the server healthy and the next call still reaches the wire', async () => {
      const t = setup()
      const s = await t.onboard()
      t.setStall(true)
      for (let i = 1; i <= 3; i++) {
        const ac = new AbortController()
        const pending = t.service.callTool({ id: s.id, tool: 'search_docs', args: { q: 'x' }, signal: ac.signal })
        await vi.waitFor(() => expect(t.calls).toHaveLength(i))
        ac.abort()
        expect(await pending).toMatchObject({ ok: false })
      }
      expect((await t.registry.get(s.id))?.health).not.toBe('failing')
      t.setStall(false)
      expect(await t.service.callTool({ id: s.id, tool: 'search_docs', args: { q: 'x' } })).toMatchObject({ ok: true })
      expect(t.calls).toHaveLength(4)
    })

    it('a backoff refusal does not count as a server failure', async () => {
      const t = setup()
      const s = await t.onboard()
      t.setCallError(new Error('down'))
      for (let i = 0; i < 3; i++) await t.service.callTool({ id: s.id, tool: 'search_docs', args: { q: 'x' } })
      // The server is now failing for real (3 genuine failures); reset health to see only what backoff adds.
      await t.registry.update(s.id, (r) => ({ ...r, health: 'healthy' }))
      const before = t.calls.length
      expect(await t.service.callTool({ id: s.id, tool: 'search_docs', args: { q: 'x' } })).toMatchObject({ ok: false })
      expect(t.calls).toHaveLength(before)
      expect((await t.registry.get(s.id))?.health).toBe('healthy')
    })

    it('cancelling an approved write after the request went out is effect_uncertain and is not retried', async () => {
      const t = setup()
      const s = await t.onboard()
      t.setStall(true)
      const ac = new AbortController()
      const pending = t.service.callTool({
        id: s.id,
        tool: 'create_note',
        args: { text: 'hi' },
        ownerWebContentsId: t.OWNER,
        signal: ac.signal
      })
      expect(await t.decide(true)).toEqual({ ok: true })
      await vi.waitFor(() => expect(t.calls).toHaveLength(1))
      ac.abort()
      expect(await pending).toEqual({ ok: false, error: 'effect_uncertain' })
      expect(t.calls).toHaveLength(1)
    })
  })
})
