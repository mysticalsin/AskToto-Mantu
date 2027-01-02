import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openPath: vi.fn() }
}))

import type { CustomMcpDraftPayload } from '@shared/custom-mcp'
import { catalogEntries, createCatalogDraft, transportFor } from './catalog'
import { readCustomMcpPolicy, serverKey, type CustomMcpPolicy, type PolicyServer } from './policy'
import { createCustomMcpRegistry, createMemoryCustomMcpStore, type Registration } from './registry'
import { toView } from './view'
import { createStdioLauncher } from './stdio-launch'

const HASH = 'ab'.repeat(32)
const SCOPE = 'api://0c0ffee0-9f3a-4b2c-8d1e-aabbccddeeff/Canary.Scope.9f3a'
const PATH = '/opt/canary-pin-9f3a/server'
const SCRIPT = '/opt/canary-pin-9f3a/server.mjs'
const ARG = '--canary-arg-9f3a'
const ENV = 'CANARY_ENV_9F3A'
const URL_PATH = 'canary-url-path-9f3a'
const URL = `https://tiles.example/${URL_PATH}`
const QUERY = 'canary-query-9f3a'
const SECRET = 'synthetic-canary-secret'

const admin = (block: unknown): string => JSON.stringify({ customMcp: block })

function policyFrom(block: unknown, platform: NodeJS.Platform = 'darwin'): CustomMcpPolicy {
  return readCustomMcpPolicy(admin(block), null, false, platform)
}

const rich = {
  allowStdio: true,
  stdioExecutables: [
    { path: SCRIPT, sha256: HASH },
    { path: PATH, sha256: HASH }
  ],
  servers: [
    { url: URL, label: 'Remote tile', catalog: 'spotlight-ref', scopes: [SCOPE], tools: ['search'] },
    { command: { path: PATH, sha256: HASH, args: [ARG], envKeys: [ENV] }, label: 'Local pin' },
    { command: { path: SCRIPT, sha256: HASH, args: [ARG], envKeys: [ENV] } }
  ]
}

function serverOf(policy: CustomMcpPolicy, path: string): PolicyServer {
  const found = policy.servers?.find((server) => server.kind === 'command' && server.path === path)
  if (!found) throw new Error('missing server')
  return found
}

function registryFor() {
  const scope = { ownerKey: 'a'.repeat(64), tenantKey: 'b'.repeat(64) }
  return createCustomMcpRegistry({
    currentScope: () => scope,
    store: createMemoryCustomMcpStore(),
    clearSecret: () => undefined
  })
}

function harness(initial: CustomMcpPolicy) {
  let current = initial
  const registry = registryFor()
  const draft = vi.fn(async (payload: CustomMcpDraftPayload, catalogId?: string) => {
    const created = await registry.create({
      label: payload.label,
      ...(catalogId ? { catalogId } : {}),
      transport: payload.transport,
      auth: payload.auth,
      state: 'draft',
      health: 'unknown',
      tools: [],
      allowedTools: [],
      catalogRevision: 0,
      toolsFingerprint: '',
      policyDigest: 'd'
    })
    if (!created.ok) return { ok: false as const, error: created.error }
    return { ok: true as const, server: toView(created.registration, () => false) }
  })
  const run = createCatalogDraft({ policy: () => current, draft, registry, hasSecret: () => false })
  return { draft, registry, run, setPolicy: (next: CustomMcpPolicy) => (current = next) }
}

describe('catalog entries stay content-free', () => {
  it('lists admitted servers without path, hash, args, env, url path, query or scope', () => {
    const policy = policyFrom(rich)
    const entries = catalogEntries(policy)
    const json = JSON.stringify(entries)
    for (const canary of [PATH, SCRIPT, HASH, ARG, ENV, URL_PATH, QUERY, SCOPE]) {
      expect(json).not.toContain(canary)
    }
    expect(entries.map((entry) => entry.key)).toEqual(catalogEntries(policy).map((entry) => entry.key))
    expect(entries.every((entry) => /^[a-f0-9]{24}$/.test(entry.key))).toBe(true)
    const url = policy.servers?.find((server) => server.kind === 'url')
    if (!url) throw new Error('missing url server')
    expect(entries[0]).toEqual({
      key: createHash('sha256').update(serverKey(url)).digest('hex').slice(0, 24),
      label: 'Remote tile',
      transport: 'https',
      target: 'tiles.example',
      catalogId: 'spotlight-ref',
      auth: 'entra'
    })
    expect(entries[1]).toMatchObject({ label: 'Local pin', transport: 'stdio', target: 'This device', auth: 'none' })
    expect(entries[1]).not.toHaveProperty('catalogId')
    expect(entries[2]).toMatchObject({ label: 'This device', transport: 'stdio', auth: 'none' })
  })

  it('marks the servers that are in the list of the person, as the draft stored them', async () => {
    const policy = policyFrom(rich)
    const { run, registry } = harness(policy)
    const added = async (): Promise<boolean[]> =>
      catalogEntries(policy, await registry.list()).map((entry) => entry.added === true)
    expect(await added()).toEqual([false, false, false])
    const keys = catalogEntries(policy).map((entry) => entry.key)
    await run({ key: keys[1]! })
    expect(await added()).toEqual([false, true, false])
    await run({ key: keys[0]! })
    await run({ key: keys[2]! })
    expect(await added()).toEqual([true, true, true])
  })

  it('is empty when custom MCP is off, killed, invalid, or has no server list', () => {
    expect(catalogEntries(policyFrom({ ...rich, allow: false }))).toEqual([])
    expect(catalogEntries(policyFrom({ ...rich, killSwitch: true }))).toEqual([])
    expect(catalogEntries(readCustomMcpPolicy('{', null))).toEqual([])
    expect(catalogEntries(readCustomMcpPolicy(null, null))).toEqual([])
    expect(catalogEntries(policyFrom({ allow: true, servers: null }))).toEqual([])
  })

  it('hides stdio entries unless stdio is allowed', () => {
    const shown = catalogEntries(policyFrom({ ...rich, allowStdio: false }))
    expect(shown.map((entry) => entry.transport)).toEqual(['https'])
  })

  it('a queried URL never becomes a catalog entry', () => {
    const invalid = readCustomMcpPolicy(admin({ servers: [{ url: `${URL}?${QUERY}=1` }] }), null)
    expect(invalid.deniedRule).toBe('customMcp.invalid')
    expect(catalogEntries(invalid)).toEqual([])
  })
})

describe('transportFor', () => {
  it('uses node mode for a pinned script and the executable itself otherwise', () => {
    const policy = policyFrom(rich)
    const url = policy.servers?.find((server) => server.kind === 'url')
    if (!url) throw new Error('missing url server')
    expect(transportFor(url)).toEqual({ kind: 'https', url: URL })
    expect(transportFor(serverOf(policy, PATH))).toEqual({
      kind: 'stdio',
      executable: PATH,
      args: [ARG],
      env: {}
    })
    expect(transportFor(serverOf(policy, SCRIPT))).toEqual({
      kind: 'stdio',
      executable: 'node',
      args: [SCRIPT, ARG],
      env: {}
    })
  })

  it.each(['.mjs', '.cjs', '.js'])('builds node mode for %s', (ext) => {
    const path = `/opt/canary-pin-9f3a/srv${ext}`
    const policy = policyFrom({
      allowStdio: true,
      servers: [{ command: { path, sha256: HASH, args: [ARG] } }]
    })
    expect(transportFor(policy.servers![0])).toEqual({
      kind: 'stdio',
      executable: 'node',
      args: [path, ARG],
      env: {}
    })
  })

  it('the node-mode transport passes the stdio launch gate for the same policy', async () => {
    const policy = policyFrom(rich)
    const launcher = createStdioLauncher({
      platform: 'darwin',
      realpath: (p) => p,
      hashFile: async () => HASH,
      baseEnv: { HOME: '/home/fake' },
      spawnDeps: {
        platform: 'darwin',
        cmdShimSpawn: () => {
          throw new Error('shim')
        },
        resolveManagedNode: () => ({ node: '/opt/managed/node' })
      }
    })
    const transport = transportFor(serverOf(policy, SCRIPT))
    if (transport.kind !== 'stdio') throw new Error('expected node stdio')
    const verdict = await launcher.verify(transport, policy)
    expect(verdict.ok).toBe(true)
  })
})

describe('draft from a catalog key', () => {
  it('returns not_found for an unknown key and for a key from a previous policy', async () => {
    const current = policyFrom({ servers: [{ url: 'https://new.example/mcp', label: 'New' }] })
    const previous = policyFrom({ servers: [{ url: 'https://old.example/mcp', label: 'Old' }] })
    const oldKey = catalogEntries(previous)[0]?.key
    if (!oldKey) throw new Error('missing previous key')
    const { run, draft, setPolicy } = harness(previous)
    setPolicy(current)
    expect(await run({ key: oldKey })).toEqual({ ok: false, error: 'not_found' })
    expect(await run({ key: 'a'.repeat(24) })).toEqual({ ok: false, error: 'not_found' })
    expect(draft).not.toHaveBeenCalled()
  })

  it('ignores a renderer bearer auth on a stdio entry', async () => {
    const policy = policyFrom(rich)
    const { run, draft } = harness(policy)
    const key = catalogEntries(policy).find((entry) => entry.label === 'Local pin')?.key
    if (!key) throw new Error('missing local key')
    await run({ key, auth: { type: 'bearer' }, secret: SECRET })
    expect(draft).toHaveBeenCalledTimes(1)
    const payload = draft.mock.calls[0]?.[0]
    expect(payload).toMatchObject({
      label: 'Local pin',
      auth: { type: 'none' },
      transport: transportFor(serverOf(policy, PATH))
    })
    expect(payload?.secret).toBeUndefined()
    expect(JSON.stringify(payload)).not.toContain(SECRET)
  })

  it('refuses renderer entra auth for a choose entry and accepts none, bearer and header', async () => {
    const policy = policyFrom({ servers: [{ url: 'https://choose.example/mcp', label: 'Choose me' }] })
    const { run, draft } = harness(policy)
    const key = catalogEntries(policy)[0]?.key
    if (!key) throw new Error('missing choose key')
    expect(await run({ key, auth: { type: 'entra', scope: SCOPE } })).toEqual({ ok: false, error: 'invalid_input' })
    expect(draft).not.toHaveBeenCalled()
    expect(await run({ key })).toEqual({ ok: false, error: 'invalid_input' })
    await run({ key, auth: { type: 'none' } })
    await run({ key, auth: { type: 'bearer' }, secret: SECRET })
    await run({ key, auth: { type: 'header', headerName: 'X-Api-Key' }, secret: SECRET })
    expect(draft.mock.calls.map((call) => call[0].auth)).toEqual([
      { type: 'none' },
      { type: 'bearer' },
      { type: 'header', headerName: 'X-Api-Key' }
    ])
    expect(draft.mock.calls[1]?.[0].secret).toBe(SECRET)
    expect(draft.mock.calls[2]?.[0].secret).toBe(SECRET)
    expect(draft.mock.calls[0]?.[0].secret).toBeUndefined()
  })

  it('uses the single admin scope for an entra entry and drops a renderer secret', async () => {
    const policy = policyFrom({
      servers: [{ url: 'https://tiles.example/mcp', label: 'Entra tile', scopes: [SCOPE] }]
    })
    const { run, draft } = harness(policy)
    const key = catalogEntries(policy)[0]?.key
    if (!key) throw new Error('missing entra key')
    await run({ key, auth: { type: 'bearer' }, secret: SECRET })
    expect(draft.mock.calls[0]?.[0]).toMatchObject({
      label: 'Entra tile',
      auth: { type: 'entra', scope: SCOPE }
    })
    expect(draft.mock.calls[0]?.[0].secret).toBeUndefined()
  })

  it('returns the existing registration for a second catalog draft and does not draft again', async () => {
    const policy = policyFrom(rich)
    const { run, draft } = harness(policy)
    const key = catalogEntries(policy).find((entry) => entry.catalogId === 'spotlight-ref')?.key
    if (!key) throw new Error('missing catalog key')
    const first = await run({ key })
    if (!first.ok) throw new Error('first draft failed')
    const second = await run({ key })
    expect(draft.mock.calls.map((call) => call[1])).toEqual(['spotlight-ref'])
    expect(second).toMatchObject({ ok: true, server: { id: first.server.id, catalogId: 'spotlight-ref' } })
    expect(first.server.catalogId).toBe('spotlight-ref')
  })

  it('drafts anew when the company changed the server behind a catalog id', async () => {
    const at = (url: string) => policyFrom({ servers: [{ url, label: 'Company brain', catalog: 'company-brain' }] })
    const { run, draft, registry, setPolicy } = harness(at('https://old.example/mcp'))
    const connect = (policy: CustomMcpPolicy) => {
      setPolicy(policy)
      return run({ key: catalogEntries(policy)[0]!.key, auth: { type: 'none' } })
    }
    await connect(at('https://old.example/mcp'))
    const moved = await connect(at('https://new.example/mcp'))
    expect(moved).toMatchObject({ ok: true, server: { target: 'new.example', catalogId: 'company-brain' } })
    expect(draft).toHaveBeenCalledTimes(2)
    expect((await registry.list()).map((row) => row.catalogId)).toEqual(['company-brain', 'company-brain'])
    expect(await connect(at('https://new.example/mcp'))).toEqual(moved)
    expect(draft).toHaveBeenCalledTimes(2)
  })

  it('a blocked row does not count: the tile is there, and Connect drafts anew', async () => {
    const policy = policyFrom(rich)
    const { run, draft, registry } = harness(policy)
    const [entry] = catalogEntries(policy)
    const first = await run({ key: entry!.key })
    if (!first.ok) throw new Error('draft failed')
    // Blocked is for good, also once the company allows the server again.
    await registry.update(first.server.id, (row) => ({ ...row, state: 'policy_blocked', rule: 'customMcp.killSwitch' }))
    expect(catalogEntries(policy, await registry.list())[0]).toEqual(entry)
    const second = await run({ key: entry!.key })
    expect(second).toMatchObject({ ok: true, server: { state: 'draft', catalogId: 'spotlight-ref' } })
    expect(draft).toHaveBeenCalledTimes(2)
  })

  it('leaves the sign-in to the person when the only scope is one nobody signs in to here', async () => {
    const policy = policyFrom({ servers: [{ url: 'https://tiles.example/mcp', scopes: ['Files.Read'] }] })
    const { run, draft } = harness(policy)
    const [entry] = catalogEntries(policy)
    expect(entry?.auth).toBe('choose')
    expect(await run({ key: entry!.key, auth: { type: 'bearer' }, secret: SECRET })).toMatchObject({ ok: true })
    expect(draft.mock.calls[0]?.[0]).toMatchObject({ auth: { type: 'bearer' }, secret: SECRET })
  })

  it('drafts one registration when two calls for the same catalog id overlap', async () => {
    const policy = policyFrom(rich)
    const { run, draft } = harness(policy)
    const key = catalogEntries(policy).find((entry) => entry.catalogId === 'spotlight-ref')?.key
    if (!key) throw new Error('missing catalog key')
    const [first, second] = await Promise.all([run({ key }), run({ key })])
    expect(draft).toHaveBeenCalledTimes(1)
    if (!first.ok || !second.ok) throw new Error('draft failed')
    expect(second.server.id).toBe(first.server.id)
  })

  it('still drafts twice when an entry has no catalog id', async () => {
    const policy = policyFrom({ servers: [{ url: 'https://choose.example/mcp', label: 'Choose me' }] })
    const { run, draft } = harness(policy)
    const key = catalogEntries(policy)[0]?.key
    if (!key) throw new Error('missing choose key')
    await Promise.all([run({ key, auth: { type: 'none' } }), run({ key, auth: { type: 'none' } })])
    expect(draft).toHaveBeenCalledTimes(2)
  })

  it('hides a stdio key once stdio is no longer allowed', async () => {
    const shown = policyFrom(rich)
    const hidden = policyFrom({ ...rich, allowStdio: false })
    const key = catalogEntries(shown).find((entry) => entry.label === 'Local pin')?.key
    if (!key) throw new Error('missing local key')
    const { run, draft } = harness(hidden)
    expect(await run({ key, auth: { type: 'bearer' }, secret: SECRET })).toEqual({ ok: false, error: 'not_found' })
    expect(draft).not.toHaveBeenCalled()
  })

  it('asks the owner to choose when the admin lists two scopes and leaks neither', () => {
    const other = 'api://0c0ffee0-9f3a-4b2c-8d1e-aabbccddeeff/Other.Scope.9f3a'
    const policy = policyFrom({ servers: [{ url: 'https://tiles.example/mcp', scopes: [SCOPE, other] }] })
    expect(catalogEntries(policy)[0]).toMatchObject({ auth: 'choose', target: 'tiles.example' })
    const json = JSON.stringify(catalogEntries(policy))
    expect(json).not.toContain('Canary.Scope')
    expect(json).not.toContain('Other.Scope')
  })

  it('shows only the hostname when the admitted URL has a port', () => {
    const policy = policyFrom({ servers: [{ url: 'https://tiles.example:8443/mcp', label: 'Ported' }] })
    expect(catalogEntries(policy)[0]?.target).toBe('tiles.example')
    expect(transportFor(policy.servers![0])).toEqual({ kind: 'https', url: 'https://tiles.example:8443/mcp' })
  })

  it('stores a label the registry can keep when the host is longer than 60 characters', async () => {
    const host = `${'a'.repeat(63)}.example`
    const policy = policyFrom({ servers: [{ url: `https://${host}/mcp` }] })
    const { run, draft } = harness(policy)
    const key = catalogEntries(policy)[0]?.key
    if (!key) throw new Error('missing host key')
    expect(catalogEntries(policy)[0]).toMatchObject({ label: host, target: host, auth: 'choose' })
    await run({ key, auth: { type: 'none' } })
    expect(draft.mock.calls[0]?.[0].label).toBe(host.slice(0, 60))
  })

  it('uses node mode for any script extension and not when that extension is only a directory', () => {
    const script = '/opt/canary-pin-9f3a/srv.JS'
    const dir = '/opt/canary-pin-9f3a/srv.mjs/bin'
    const policy = policyFrom({
      allowStdio: true,
      servers: [{ command: { path: script, sha256: HASH } }, { command: { path: dir, sha256: HASH } }]
    })
    expect(transportFor(policy.servers![0])).toMatchObject({ executable: 'node', args: [script] })
    expect(transportFor(policy.servers![1])).toEqual({ kind: 'stdio', executable: dir, args: [], env: {} })
  })

  it('refuses an oversized secret before draft and does not forward it', async () => {
    const policy = policyFrom({ servers: [{ url: 'https://choose.example/mcp', label: 'Choose me' }] })
    const { run, draft } = harness(policy)
    const key = catalogEntries(policy)[0]?.key
    if (!key) throw new Error('missing choose key')
    const secret = 's'.repeat(4097)
    expect(await run({ key, auth: { type: 'bearer' }, secret })).toEqual({ ok: false, error: 'invalid_input' })
    expect(draft).not.toHaveBeenCalled()
    expect(JSON.stringify(draft.mock.calls)).not.toContain(secret)
  })

  it('records a stdio catalog id and still ignores a renderer secret', async () => {
    const policy = policyFrom({
      allowStdio: true,
      stdioExecutables: [{ path: PATH, sha256: HASH }],
      servers: [{ command: { path: PATH, sha256: HASH, args: [ARG] }, catalog: 'local-pin', label: 'Local pin' }]
    })
    const { run, draft } = harness(policy)
    const key = catalogEntries(policy)[0]?.key
    if (!key) throw new Error('missing local key')
    const first = await run({ key, auth: { type: 'bearer' }, secret: SECRET })
    if (!first.ok) throw new Error('draft failed')
    expect(draft.mock.calls[0]?.[0].auth).toEqual({ type: 'none' })
    expect(draft.mock.calls[0]?.[0].secret).toBeUndefined()
    expect(first.server.catalogId).toBe('local-pin')
    expect(first.server.target).toBe('local process: server')
    const shown = JSON.stringify(first.server)
    expect(shown).not.toContain(PATH)
    expect(shown).not.toContain(ARG)
    expect(shown).not.toContain(SECRET)
  })

  it('a repeat choose draft ignores a later entra auth', async () => {
    const policy = policyFrom({
      servers: [{ url: 'https://choose.example/mcp', label: 'Choose me', catalog: 'company-brain' }]
    })
    const { run, draft } = harness(policy)
    const key = catalogEntries(policy)[0]?.key
    if (!key) throw new Error('missing choose key')
    const first = await run({ key, auth: { type: 'none' } })
    if (!first.ok) throw new Error('first draft failed')
    const second = await run({ key, auth: { type: 'entra', scope: SCOPE } })
    expect(draft).toHaveBeenCalledTimes(1)
    expect(second).toMatchObject({ ok: true, server: { id: first.server.id, catalogId: 'company-brain' } })
  })
})

function registration(over: Partial<Registration> = {}): Registration {
  return {
    id: `cmcp-${'a'.repeat(24)}`,
    label: 'Docs',
    transport: { kind: 'https', url: 'https://mcp.example.com/mcp' },
    auth: { type: 'bearer' },
    state: 'draft',
    health: 'unknown',
    tools: [],
    allowedTools: [],
    catalogRevision: 0,
    toolsFingerprint: 'fp',
    policyDigest: 'pd',
    createdAt: 1,
    updatedAt: 1,
    ...over
  }
}

describe('registration view', () => {
  it('copies catalogId onto the view and leaves the field off when unset', () => {
    const plain = toView(registration(), () => true)
    expect(plain.catalogId).toBeUndefined()
    expect(Object.keys(plain)).not.toContain('catalogId')
    expect(toView(registration({ catalogId: 'spotlight-ref' }), () => false).catalogId).toBe('spotlight-ref')
  })

  it('never reports a stored secret for none or entra auth', () => {
    expect(toView(registration({ auth: { type: 'none' } }), () => true).hasSecret).toBe(false)
    const entra = toView(registration({ auth: { type: 'entra', scope: 'api://example/access' } }), () => true)
    expect(entra.hasSecret).toBe(false)
    expect(toView(registration(), () => true).hasSecret).toBe(true)
    expect(toView(registration(), () => false).hasSecret).toBe(false)
  })

  it('keeps a closed error and the policy rule, and hides a local path behind its basename', () => {
    const viewed = toView(
      registration({
        transport: { kind: 'stdio', executable: '/opt/pin/server', args: ['--flag'], env: { HOME: '/tmp' } },
        lastError: 'policy_blocked',
        rule: 'customMcp.allowStdio'
      }),
      () => true
    )
    expect(viewed.target).toBe('local process: server')
    expect(viewed.lastError).toBe('policy_blocked')
    expect(viewed.rule).toBe('customMcp.allowStdio')
    const shown = JSON.stringify(viewed)
    expect(shown).not.toContain('/opt/pin')
    expect(shown).not.toContain('--flag')
    expect(shown).not.toContain('HOME')
  })

  it('hides a node script path that lives only in the launch arguments', () => {
    const script = '/opt/canary-pin-9f3a/server.mjs'
    const viewed = toView(
      registration({
        transport: { kind: 'stdio', executable: 'node', args: [script, '--canary-arg-9f3a'], env: {} }
      }),
      () => false
    )
    expect(viewed.target).toBe('local process: node')
    const shown = JSON.stringify(viewed)
    expect(shown).not.toContain(script)
    expect(shown).not.toContain('--canary-arg-9f3a')
  })
})
