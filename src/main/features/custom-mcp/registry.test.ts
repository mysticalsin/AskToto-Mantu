import { describe, expect, it, vi } from 'vitest'
import { CUSTOM_MCP_ID } from '@shared/custom-mcp'
import { createCustomMcpRegistry, createMemoryCustomMcpStore, type NewRegistration } from './registry'

const key = (c: string) => c.repeat(64)
const scopeA = { ownerKey: key('a'), tenantKey: key('b') }
const scopeB = { ownerKey: key('c'), tenantKey: key('d') }

const draft = (over: Partial<NewRegistration> = {}): NewRegistration => ({
  label: 'Docs',
  transport: { kind: 'https', url: 'https://mcp.example.com/mcp' },
  auth: { type: 'bearer' },
  state: 'draft',
  health: 'unknown',
  tools: [],
  allowedTools: [],
  catalogRevision: 0,
  toolsFingerprint: '',
  policyDigest: '',
  ...over
})

function setup() {
  let scope: typeof scopeA | null = scopeA
  const clearSecret = vi.fn()
  const store = createMemoryCustomMcpStore()
  const registry = createCustomMcpRegistry({ currentScope: () => scope, store, clearSecret })
  return { registry, clearSecret, store, setScope: (s: typeof scope) => (scope = s) }
}

describe('custom MCP registry', () => {
  it('ids match the cmcp- regex and the mcpSecrets id rule', async () => {
    const { registry } = setup()
    const r = await registry.create(draft())
    if (!r.ok) throw new Error('create failed')
    expect(r.registration.id).toMatch(CUSTOM_MCP_ID)
    expect(r.registration.id).toMatch(/^[a-z0-9-]{1,40}$/i)
  })

  it('scopes are isolated and another scope id is not found', async () => {
    const { registry, setScope } = setup()
    const r = await registry.create(draft())
    if (!r.ok) throw new Error('create failed')
    setScope(scopeB)
    expect(await registry.list()).toEqual([])
    expect(await registry.get(r.registration.id)).toBeNull()
    expect(await registry.remove(r.registration.id)).toBe(false)
    expect(await registry.update(r.registration.id, (x) => x)).toBeNull()
    setScope(scopeA)
    expect(await registry.list()).toHaveLength(1)
  })

  it('without an owner scope nothing is created', async () => {
    const { registry, setScope } = setup()
    setScope(null)
    expect(await registry.create(draft())).toEqual({ ok: false, error: 'auth_required' })
    expect(await registry.list()).toEqual([])
  })

  it('max 8 per scope', async () => {
    const { registry } = setup()
    for (let i = 0; i < 8; i++) expect((await registry.create(draft())).ok).toBe(true)
    expect(await registry.create(draft())).toEqual({ ok: false, error: 'too_many_servers' })
  })

  it('remove clears the stored secret', async () => {
    const { registry, clearSecret } = setup()
    const r = await registry.create(draft())
    if (!r.ok) throw new Error('create failed')
    expect(await registry.remove(r.registration.id)).toBe(true)
    expect(clearSecret).toHaveBeenCalledWith(r.registration.id)
    expect(await registry.list()).toEqual([])
  })

  it('sign-out disables all registrations in that scope only', async () => {
    const { registry, setScope } = setup()
    const a = await registry.create(draft({ state: 'enabled' }))
    setScope(scopeB)
    const b = await registry.create(draft({ state: 'enabled' }))
    if (!a.ok || !b.ok) throw new Error('create failed')
    const changed = await registry.disableAll(scopeA)
    expect(changed).toEqual([a.registration.id])
    expect((await registry.get(b.registration.id))?.state).toBe('enabled')
    setScope(scopeA)
    expect((await registry.get(a.registration.id))?.state).toBe('disabled')
  })

  describe('researchTools', () => {
    const tool = (name: string, effect: 'read' | 'create', properties: string[] = ['query']) => ({
      name,
      description: 'd',
      effect,
      inputDigest: 'x',
      required: properties,
      properties,
      closed: true
    })
    async function withTools() {
      const s = setup()
      const r = await s.registry.create(
        draft({
          state: 'enabled',
          tools: [
            tool('search_docs', 'read'),
            tool('create_note', 'create', ['text']),
            tool('send_mail', 'read'),
            tool('list_all', 'read', []),
            tool('two_args', 'read', ['query', 'limit']),
            tool('not_allowed', 'read')
          ],
          allowedTools: ['search_docs', 'create_note', 'send_mail', 'list_all', 'two_args']
        })
      )
      if (!r.ok) throw new Error('create failed')
      return { ...s, id: r.registration.id }
    }

    it('defaults to none and stores a read, single-query subset of allowedTools', async () => {
      const { registry, id } = await withTools()
      expect((await registry.get(id))?.researchTools ?? []).toEqual([])
      const r = await registry.setResearchTools(id, ['search_docs'])
      expect(r).toMatchObject({ ok: true })
      expect((await registry.get(id))?.researchTools).toEqual(['search_docs'])
      expect(await registry.setResearchTools(id, [])).toMatchObject({ ok: true })
      expect((await registry.get(id))?.researchTools).toEqual([])
    })

    it('refuses non-read, send-like, non-query and non-allowed tools and stores nothing', async () => {
      const { registry, id } = await withTools()
      const expectations: Array<[string, string]> = [
        ['create_note', 'needs_approval'],
        ['send_mail', 'needs_approval'],
        ['list_all', 'not_researchable'],
        ['two_args', 'not_researchable'],
        ['not_allowed', 'tool_not_allowed'],
        ['missing', 'tool_not_allowed']
      ]
      for (const [name, error] of expectations) {
        expect(await registry.setResearchTools(id, ['search_docs', name])).toEqual({ ok: false, error })
      }
      expect((await registry.get(id))?.researchTools ?? []).toEqual([])
    })

    it('unknown id and another scope are not found', async () => {
      const { registry, id, setScope } = await withTools()
      expect(await registry.setResearchTools('cmcp-' + 'f'.repeat(24), [])).toEqual({ ok: false, error: 'not_found' })
      setScope(scopeB)
      expect(await registry.setResearchTools(id, ['search_docs'])).toEqual({ ok: false, error: 'not_found' })
    })
  })

  it('a corrupt entry in the file is dropped, not trusted', async () => {
    const { registry, store } = setup()
    const r = await registry.create(draft())
    if (!r.ok) throw new Error('create failed')
    const k = registry.scopeKey() as string
    const saved = (await store.load(k)) as { registrations: unknown[] }
    await store.save(k, { registrations: [...saved.registrations, { id: '../../x', state: 'enabled' }] })
    expect(await registry.list()).toHaveLength(1)
  })

  it('round-trips catalogId and still loads a stored file that omits it', async () => {
    const { registry, store } = setup()
    const created = await registry.create(draft())
    if (!created.ok) throw new Error('create failed')
    expect(created.registration.catalogId).toBeUndefined()
    const saved = await registry.setCatalogId(created.registration.id, 'spotlight-ref')
    expect(saved?.catalogId).toBe('spotlight-ref')
    const again = createCustomMcpRegistry({
      currentScope: () => scopeA,
      store,
      clearSecret: () => undefined
    })
    expect((await again.get(created.registration.id))?.catalogId).toBe('spotlight-ref')

    const bare = await registry.create(draft({ label: 'Bare' }))
    if (!bare.ok) throw new Error('create failed')
    const k = registry.scopeKey() as string
    const raw = (await store.load(k)) as { registrations: Array<Record<string, unknown>> }
    await store.save(k, {
      registrations: raw.registrations.map((row) => {
        const { catalogId: _omit, ...rest } = row
        return rest
      })
    })
    const loaded = await registry.list()
    expect(loaded).toHaveLength(2)
    expect(loaded.every((row) => row.catalogId === undefined)).toBe(true)
  })

  it('drops only the registration whose stored catalogId is invalid', async () => {
    const { registry, store } = setup()
    const good = await registry.create(draft())
    if (!good.ok) throw new Error('create failed')
    await registry.setCatalogId(good.registration.id, 'spotlight-ref')
    const k = registry.scopeKey() as string
    const raw = (await store.load(k)) as { registrations: Array<Record<string, unknown>> }
    const clone = { ...raw.registrations[0], id: `cmcp-${'c'.repeat(24)}`, label: 'Bad catalog', catalogId: 'Bad Id' }
    await store.save(k, { registrations: [...raw.registrations, clone] })
    const loaded = await registry.list()
    expect(loaded.map((row) => row.id)).toEqual([good.registration.id])
    expect(loaded[0]?.catalogId).toBe('spotlight-ref')
  })

  it('rejects an invalid or unknown catalog id and does not retarget a stored one', async () => {
    const { registry } = setup()
    const created = await registry.create(draft())
    if (!created.ok) throw new Error('create failed')
    expect(await registry.setCatalogId(created.registration.id, 'Bad Id')).toBeNull()
    expect(await registry.setCatalogId(`cmcp-${'d'.repeat(24)}`, 'spotlight-ref')).toBeNull()
    expect((await registry.get(created.registration.id))?.catalogId).toBeUndefined()
    await registry.setCatalogId(created.registration.id, 'spotlight-ref')
    const retarget = await registry.setCatalogId(created.registration.id, 'other-slot')
    expect(retarget?.catalogId).toBe('spotlight-ref')
  })
})
