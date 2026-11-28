import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CustomMcpView } from '@shared/custom-mcp'
import type { PublicSettings } from '@shared/ipc'
import type { CatalogSheetTile } from '@shared/mcp-catalog'
import { deferred, mountComponent, type El } from '../../../test-helpers/hook-runtime'
import { ClickupCard, McpConnectionCard, PlaneCard } from '../ProductConnections'
import { M365ConnectSection } from '../M365ConnectSection'
import { CatalogSheet } from './CatalogSheet'

vi.mock('react', async (original) =>
  (await import('../../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const KEY = 'ab'.repeat(12)
const ID = `cmcp-${KEY}`

function settings(over: Record<string, unknown> = {}): PublicSettings {
  return {
    liveCoach: true,
    liveCoachSources: {},
    managedKeys: [],
    mcpConnections: [],
    ...over
  } as unknown as PublicSettings
}

function tile(over: Partial<CatalogSheetTile> = {}): CatalogSheetTile {
  return {
    id: `catalog:${KEY}`,
    label: 'Spotlight Ref',
    kind: 'catalog',
    auth: 'none',
    key: KEY,
    catalogId: 'spotlight-ref',
    builtinId: null,
    connectedRowId: null,
    ...over
  }
}

function server(over: Partial<CustomMcpView> = {}): CustomMcpView {
  return {
    id: ID,
    label: 'Spotlight Ref',
    transport: 'stdio',
    target: 'This device',
    authType: 'none',
    hasSecret: false,
    state: 'review',
    health: 'unknown',
    tools: [
      {
        name: 'search_references',
        description: 'd',
        effect: 'read',
        allowed: true,
        research: false,
        researchable: true
      }
    ],
    ...over
  }
}

function install(customMcp: Record<string, unknown>, media = false): void {
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: media }),
    toto: { customMcp }
  })
}

function mount(over: Partial<Parameters<typeof CatalogSheet>[0]> = {}) {
  const focus = vi.fn()
  const onClose = vi.fn()
  const onOpenRow = vi.fn()
  const patch = vi.fn()
  const props = {
    open: true,
    onClose,
    addButton: { current: { focus } },
    tiles: [tile()],
    settings: settings(),
    patch,
    onOpenRow,
    ...over
  }
  const mounted = mountComponent(CatalogSheet as never, props as never)
  return { mounted, focus, onClose, onOpenRow, patch, props }
}

function labeled(mounted: ReturnType<typeof mountComponent>, label: string): El {
  return mounted.one((el) => el.props['aria-label'] === label, label)
}

async function reachConnected(mounted: ReturnType<typeof mountComponent>): Promise<void> {
  mounted.one((el) => el.props['data-tile'] === `catalog:${KEY}`, 'tile').props.onClick()
  await mounted.settle()
  labeled(mounted, 'Test').props.onClick()
  await mounted.settle()
  labeled(mounted, 'Connect').props.onClick()
  await mounted.settle()
}

function scopeSwitch(mounted: ReturnType<typeof mountComponent>, label: 'Ask' | 'Coach'): El {
  const found = mounted.all().find((el) => el.props.ariaLabel === label)
  if (!found) throw new Error(`missing ${label} switch`)
  return found
}

function fields(mounted: ReturnType<typeof mountComponent>): El[] {
  return mounted.all().filter((el) => el.type === 'input' || el.type === 'select' || el.type === 'textarea')
}

describe('Catalog sheet', () => {
  it('tests a none-auth tile with the key only and no typed field', async () => {
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    install({ draftFromCatalog })
    const { mounted } = mount()
    mounted.one((el) => el.props['data-tile'] === `catalog:${KEY}`, 'tile').props.onClick()
    await mounted.settle()
    expect(fields(mounted)).toHaveLength(0)
    expect(labeled(mounted, 'Connect').props.disabled).toBe(true)
    labeled(mounted, 'Test').props.onClick()
    expect(draftFromCatalog).toHaveBeenCalledTimes(1)
    const payload = draftFromCatalog.mock.calls[0]![0]
    expect(payload).toEqual({ key: KEY })
    expect(payload).not.toHaveProperty('transport')
    expect(payload).not.toHaveProperty('url')
    expect(JSON.stringify(payload)).not.toMatch(/path|\\\\/)
    labeled(mounted, 'Connect').props.onClick()
    expect(draftFromCatalog).toHaveBeenCalledTimes(1)
  })

  it('sends one Test when the button is clicked twice before the result', async () => {
    const gate = deferred<{ ok: true; server: CustomMcpView }>()
    const draftFromCatalog = vi.fn(() => gate.promise)
    install({ draftFromCatalog })
    const { mounted } = mount()
    mounted.one((el) => el.props['data-tile'] === `catalog:${KEY}`, 'tile').props.onClick()
    await mounted.settle()
    const test = labeled(mounted, 'Test')
    test.props.onClick()
    test.props.onClick()
    expect(draftFromCatalog).toHaveBeenCalledTimes(1)
    gate.resolve({ ok: true, server: server() })
    await mounted.settle()
    expect((mounted.tree() as El).props['data-step']).toBe('reviewed')
  })

  it('sends one Connect when the button is clicked twice before the card returns', async () => {
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const gate = deferred<{ ok: true; server: CustomMcpView }>()
    const requestEnable = vi.fn(() => gate.promise)
    install({ draftFromCatalog, requestEnable })
    const { mounted } = mount()
    mounted.one((el) => el.props['data-tile'] === `catalog:${KEY}`, 'tile').props.onClick()
    await mounted.settle()
    labeled(mounted, 'Test').props.onClick()
    await mounted.settle()
    const connect = labeled(mounted, 'Connect')
    connect.props.onClick()
    connect.props.onClick()
    expect(requestEnable).toHaveBeenCalledTimes(1)
    gate.resolve({ ok: true, server: server() })
    await mounted.settle()
    expect((mounted.tree() as El).props['data-step']).toBe('connected')
  })

  it('requires auth on a choose tile before Test', async () => {
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    install({ draftFromCatalog })
    const { mounted } = mount({ tiles: [tile({ auth: 'choose', label: 'Deals', catalogId: null })] })
    mounted.one((el) => el.props['data-tile'] === `catalog:${KEY}`, 'tile').props.onClick()
    await mounted.settle()
    expect(labeled(mounted, 'Test').props.disabled).toBe(true)
    labeled(mounted, 'Test').props.onClick()
    expect(draftFromCatalog).not.toHaveBeenCalled()
    fields(mounted).find((el) => el.type === 'select')!.props.onChange({ target: { value: 'bearer' } })
    await mounted.settle()
    expect(labeled(mounted, 'Test').props.disabled).toBe(true)
    const token = fields(mounted).find((el) => el.props['aria-label'] === 'Access token')
    token!.props.onChange({ target: { value: 'tok' } })
    await mounted.settle()
    expect(labeled(mounted, 'Test').props.disabled).toBe(false)
    labeled(mounted, 'Test').props.onClick()
    expect(draftFromCatalog).toHaveBeenCalledWith({ key: KEY, auth: { type: 'bearer' }, secret: 'tok' })
    expect(JSON.stringify(draftFromCatalog.mock.calls[0]![0])).not.toMatch(/transport|url|path/)
    await mounted.settle()
    const secret = fields(mounted).find((el) => el.props['aria-label'] === 'Access token')
    expect(secret?.props.value).toBe('')
  })

  it('opens an already connected tile instead of the form', () => {
    const { mounted, onOpenRow, focus, onClose } = mount({
      tiles: [tile({ connectedRowId: ID, label: 'Spotlight Ref' })]
    })
    const button = mounted.one((el) => el.props['data-tile'] === `catalog:${KEY}`, 'tile')
    expect(button.props['aria-label']).toBe('Spotlight Ref, connected')
    button.props.onClick()
    expect(onOpenRow).toHaveBeenCalledWith(ID)
    expect(onClose).toHaveBeenCalled()
    expect(focus).toHaveBeenCalled()
  })

  it('closes on Escape and returns focus to Add', () => {
    const { mounted, focus, onClose } = mount()
    const preventDefault = vi.fn()
    ;(mounted.tree() as El).props.onKeyDown({ key: 'Escape', preventDefault })
    expect(preventDefault).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
    expect(focus).toHaveBeenCalled()
  })

  it('traps Tab inside the dialog', () => {
    const { mounted } = mount()
    const first = { focus: vi.fn() }
    const last = { focus: vi.fn() }
    const preventDefault = vi.fn()
    vi.stubGlobal('document', { activeElement: last })
    ;(mounted.tree() as El).props.onKeyDown({
      key: 'Tab',
      preventDefault,
      currentTarget: { querySelectorAll: () => [first, last] }
    })
    expect(preventDefault).toHaveBeenCalled()
    expect(first.focus).toHaveBeenCalled()
    vi.stubGlobal('document', { activeElement: first })
    const shift = vi.fn()
    ;(mounted.tree() as El).props.onKeyDown({
      key: 'Tab',
      shiftKey: true,
      preventDefault: shift,
      currentTarget: { querySelectorAll: () => [first, last] }
    })
    expect(last.focus).toHaveBeenCalled()
  })

  it('drops the rise transform when the reader prefers reduced motion', async () => {
    install({}, true)
    const reduced = mount()
    expect((reduced.mounted.tree() as El).props.style).toEqual({ opacity: 1 })
    expect((reduced.mounted.tree() as El).props.style.transform).toBeUndefined()
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }), toto: { customMcp: {} } })
    const moving = mount()
    expect((moving.mounted.tree() as El).props.style.transform).toBe('translateY(6px)')
    await moving.mounted.settle()
    expect((moving.mounted.tree() as El).props.style.transform).toBe('translateY(0)')
    expect((moving.mounted.tree() as El).props.style.transition).toMatch(/180ms/)
  })

  it('ignores a Test result that lands after Cancel', async () => {
    const gate = deferred<{ ok: true; server: CustomMcpView }>()
    const draftFromCatalog = vi.fn(() => gate.promise)
    install({ draftFromCatalog })
    const { mounted } = mount()
    mounted.one((el) => el.props['data-tile'] === `catalog:${KEY}`, 'tile').props.onClick()
    await mounted.settle()
    labeled(mounted, 'Test').props.onClick()
    await mounted.settle()
    expect((mounted.tree() as El).props['data-step']).toBe('testing')
    labeled(mounted, 'Cancel').props.onClick()
    await mounted.settle()
    gate.resolve({ ok: true, server: server({ tools: [{ ...server().tools[0]!, name: 'secret_tool' }] }) })
    await mounted.settle()
    expect((mounted.tree() as El).props['data-step']).toBe('form')
    expect(mounted.text()).not.toContain('secret_tool')
    expect(labeled(mounted, 'Connect').props.disabled).toBe(true)
  })

  it('shows the organisation refusal and never the server text', async () => {
    const draftFromCatalog = vi.fn(async () => ({
      ok: false,
      error: 'dial tcp 10.1.2.3 refused, token=abc',
      rule: 'customMcp.serverNotListed'
    }))
    install({ draftFromCatalog })
    const { mounted } = mount()
    mounted.one((el) => el.props['data-tile'] === `catalog:${KEY}`, 'tile').props.onClick()
    await mounted.settle()
    labeled(mounted, 'Test').props.onClick()
    await mounted.settle()
    expect(mounted.text()).toContain("Not on your organisation's list")
    expect(mounted.text()).not.toMatch(/10\.1\.2\.3|token=abc/)
    expect((mounted.tree() as El).props['data-step']).toBe('failed')
  })

  it('returns to reviewed when the confirm card is declined', async () => {
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const requestEnable = vi.fn(async () => ({ ok: false, error: 'not_approved' }))
    install({ draftFromCatalog, requestEnable })
    const { mounted } = mount()
    mounted.one((el) => el.props['data-tile'] === `catalog:${KEY}`, 'tile').props.onClick()
    await mounted.settle()
    labeled(mounted, 'Test').props.onClick()
    await mounted.settle()
    expect(mounted.text()).toContain('search_references')
    labeled(mounted, 'Connect').props.onClick()
    await mounted.settle()
    expect(requestEnable).toHaveBeenCalledWith(ID)
    expect((mounted.tree() as El).props['data-step']).toBe('reviewed')
    expect(labeled(mounted, 'Connect').props.disabled).toBe(false)
    expect(mounted.text()).toContain('Not approved.')
    expect(mounted.text()).not.toContain('not_approved')
  })

  it('keeps the https address when Other server uses a header', async () => {
    const draft = vi.fn(async () => ({ ok: true, server: server({ transport: 'https', target: 'mcp.example.test' }) }))
    install({ draft })
    const { mounted } = mount({
      tiles: [tile({ id: 'other', label: 'Other server', kind: 'other', auth: null, key: null, builtinId: 'other' })]
    })
    mounted.one((el) => el.props['data-tile'] === 'other', 'tile').props.onClick()
    await mounted.settle()
    const address = (): El => fields(mounted).find((el) => el.props['aria-label'] === 'Server address')!
    fields(mounted).find((el) => el.type === 'select')!.props.onChange({ target: { value: 'header' } })
    await mounted.settle()
    address().props.onChange({ target: { value: 'https://user:s3cret@mcp.example.test/mcp' } })
    await mounted.settle()
    fields(mounted).find((el) => el.props['aria-label'] === 'Header name')!.props.onChange({
      target: { value: 'X-Api-Key' }
    })
    await mounted.settle()
    fields(mounted).find((el) => el.props['aria-label'] === 'Header value')!.props.onChange({
      target: { value: 'tok' }
    })
    await mounted.settle()
    expect(labeled(mounted, 'Test').props.disabled).toBe(false)
    labeled(mounted, 'Test').props.onClick()
    await mounted.settle()
    expect(draft).not.toHaveBeenCalled()
    expect(mounted.text()).not.toContain('s3cret')
    expect(mounted.text()).toContain('without a username or password')
    address().props.onChange({ target: { value: 'https://mcp.example.test/mcp' } })
    await mounted.settle()
    labeled(mounted, 'Test').props.onClick()
    const payload = draft.mock.calls[0]![0] as {
      transport: { kind: string; url: string }
      auth: { type: string; headerName?: string }
      secret?: string
    }
    expect(payload.transport).toEqual({ kind: 'https', url: 'https://mcp.example.test/mcp' })
    expect(payload.auth).toEqual({ type: 'header', headerName: 'X-Api-Key' })
    expect(payload.secret).toBe('tok')
    expect(JSON.stringify(payload)).not.toContain('s3cret')
  })

  it('replaces an earlier refusal when the next address is rejected', async () => {
    const draft = vi.fn(async () => ({
      ok: false as const,
      error: 'probe_failed',
      rule: 'customMcp.probeFailed',
      message: 'dial 10.1.2.3 token=abc'
    }))
    install({ draft })
    const { mounted } = mount({
      tiles: [tile({ id: 'other', label: 'Other server', kind: 'other', auth: null, key: null, builtinId: 'other' })]
    })
    mounted.one((el) => el.props['data-tile'] === 'other', 'tile').props.onClick()
    await mounted.settle()
    const address = (): El => fields(mounted).find((el) => el.props['aria-label'] === 'Server address')!
    fields(mounted).find((el) => el.type === 'select')!.props.onChange({ target: { value: 'none' } })
    await mounted.settle()
    address().props.onChange({ target: { value: 'https://mcp.example.test/mcp' } })
    await mounted.settle()
    labeled(mounted, 'Test').props.onClick()
    await mounted.settle()
    expect(draft).toHaveBeenCalledTimes(1)
    expect(mounted.text()).toContain('Could not reach the server.')
    expect(mounted.text()).not.toContain('10.1.2.3')
    expect(mounted.text()).not.toContain('token=abc')
    address().props.onChange({ target: { value: 'https://user:s3cret@mcp.example.test/mcp' } })
    await mounted.settle()
    labeled(mounted, 'Test').props.onClick()
    await mounted.settle()
    expect(draft).toHaveBeenCalledTimes(1)
    expect(mounted.text()).toContain('without a username or password')
    expect(mounted.text()).not.toContain('Could not reach the server.')
    expect(mounted.text()).not.toContain('s3cret')
  })

  it('reuses the existing cards for the built-in tiles', async () => {
    install({})
    const tiles = [
      tile({
        id: 'builtin:bidstack',
        label: 'Polo Pre-Sales',
        kind: 'builtin',
        auth: null,
        key: null,
        builtinId: 'bidstack'
      }),
      tile({ id: 'builtin:plane', label: 'Plane', kind: 'builtin', auth: null, key: null, builtinId: 'plane' }),
      tile({ id: 'builtin:clickup', label: 'ClickUp', kind: 'builtin', auth: null, key: null, builtinId: 'clickup' }),
      tile({ id: 'builtin:m365', label: 'Microsoft 365', kind: 'builtin', auth: null, key: null, builtinId: 'm365' })
    ]
    const { mounted } = mount({ tiles })
    const expectCard = async (id: string, type: unknown): Promise<void> => {
      mounted.one((el) => el.props['data-tile'] === id, id).props.onClick()
      await mounted.settle()
      expect(mounted.byType(type)).toHaveLength(1)
      expect(mounted.all().some((el) => el.props['aria-label'] === 'Test')).toBe(false)
      labeled(mounted, 'Back').props.onClick()
      await mounted.settle()
    }
    await expectCard('builtin:bidstack', McpConnectionCard)
    await expectCard('builtin:plane', PlaneCard)
    await expectCard('builtin:clickup', ClickupCard)
    await expectCard('builtin:m365', M365ConnectSection)
  })

  it('offers Ask and Coach off after Connect, and does not turn the coach on', async () => {
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const requestEnable = vi.fn(async () => ({ ok: true, server: server({ state: 'enabled' }) }))
    const setResearchTools = vi.fn(async () => ({ ok: true }))
    install({ draftFromCatalog, requestEnable, setResearchTools })
    const { mounted, patch } = mount({ settings: settings({ liveCoach: false, liveCoachSources: { other: true } }) })
    mounted.one((el) => el.props['data-tile'] === `catalog:${KEY}`, 'tile').props.onClick()
    await mounted.settle()
    labeled(mounted, 'Test').props.onClick()
    await mounted.settle()
    labeled(mounted, 'Connect').props.onClick()
    await mounted.settle()
    expect((mounted.tree() as El).props['data-step']).toBe('connected')
    const ask = mounted.byType(
      mounted.all().find((el) => el.props.ariaLabel === 'Ask')!.type as never
    )
    expect(ask[0]!.props.on).toBe(false)
    expect(mounted.text()).toContain('Coach is off')
    const coach = mounted.all().find((el) => el.props.ariaLabel === 'Coach')!
    expect(coach.props.disabled).toBe(true)
    coach.props.onChange(true)
    expect(patch).not.toHaveBeenCalled()
    ask[0]!.props.onChange(true)
    await mounted.settle()
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(true)
    expect(setResearchTools).toHaveBeenCalledWith(ID, ['search_references'])
    scopeSwitch(mounted, 'Ask').props.onChange(false)
    await mounted.settle()
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(false)
    expect(setResearchTools).toHaveBeenLastCalledWith(ID, [])
  })

  it('puts Ask and Coach back when the save is rejected', async () => {
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const requestEnable = vi.fn(async () => ({ ok: true, server: server({ state: 'enabled' }) }))
    const setResearchTools = vi.fn(async () => ({ ok: false, error: 'not_found' }))
    install({ draftFromCatalog, requestEnable, setResearchTools })
    const patch = vi.fn(() => Promise.reject(new Error('write failed')))
    const { mounted } = mount({
      patch,
      settings: settings({ liveCoach: true, liveCoachSources: { other: true } })
    })
    mounted.one((el) => el.props['data-tile'] === `catalog:${KEY}`, 'tile').props.onClick()
    await mounted.settle()
    labeled(mounted, 'Test').props.onClick()
    await mounted.settle()
    labeled(mounted, 'Connect').props.onClick()
    await mounted.settle()
    const coach = (): El => mounted.all().find((el) => el.props.ariaLabel === 'Coach')!
    const ask = (): El => mounted.all().find((el) => el.props.ariaLabel === 'Ask')!
    expect(coach().props.on).toBe(false)
    coach().props.onChange(true)
    await mounted.settle()
    expect(patch).toHaveBeenCalledWith({ liveCoachSources: { other: true, 'spotlight-ref': true } })
    expect(patch.mock.calls[0]![0]).not.toHaveProperty('liveCoach')
    expect(coach().props.on).toBe(false)
    ask().props.onChange(true)
    await mounted.settle()
    expect(setResearchTools).toHaveBeenCalledWith(ID, ['search_references'])
    expect(ask().props.on).toBe(false)
  })

  it('puts Ask back when the research write rejects', async () => {
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const requestEnable = vi.fn(async () => ({ ok: true, server: server({ state: 'enabled' }) }))
    const setResearchTools = vi.fn(() => Promise.reject(new Error('write failed')))
    install({ draftFromCatalog, requestEnable, setResearchTools })
    const { mounted } = mount()
    await reachConnected(mounted)
    scopeSwitch(mounted, 'Ask').props.onChange(true)
    await mounted.settle()
    expect(setResearchTools).toHaveBeenCalledWith(ID, ['search_references'])
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(false)
  })

  it('puts Ask back when the research write throws', async () => {
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const requestEnable = vi.fn(async () => ({ ok: true, server: server({ state: 'enabled' }) }))
    const setResearchTools = vi.fn(() => {
      throw new Error('write failed')
    })
    install({ draftFromCatalog, requestEnable, setResearchTools })
    const { mounted } = mount()
    await reachConnected(mounted)
    scopeSwitch(mounted, 'Ask').props.onChange(true)
    await mounted.settle()
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(false)
  })

  it('puts Ask back when this build has no research write', async () => {
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const requestEnable = vi.fn(async () => ({ ok: true, server: server({ state: 'enabled' }) }))
    install({ draftFromCatalog, requestEnable })
    const { mounted } = mount()
    await reachConnected(mounted)
    scopeSwitch(mounted, 'Ask').props.onChange(true)
    await mounted.settle()
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(false)
  })

  it('keeps Coach on after the source save resolves', async () => {
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const requestEnable = vi.fn(async () => ({ ok: true, server: server({ state: 'enabled' }) }))
    install({
      draftFromCatalog,
      requestEnable,
      setResearchTools: vi.fn(async () => ({ ok: true }))
    })
    const patch = vi.fn(async () => settings())
    const { mounted } = mount({
      patch,
      settings: settings({ liveCoach: true, liveCoachSources: { other: true } })
    })
    await reachConnected(mounted)
    expect(scopeSwitch(mounted, 'Coach').props.on).toBe(false)
    scopeSwitch(mounted, 'Coach').props.onChange(true)
    await mounted.settle()
    expect(patch).toHaveBeenCalledWith({ liveCoachSources: { other: true, 'spotlight-ref': true } })
    expect(patch.mock.calls[0]![0]).not.toHaveProperty('liveCoach')
    expect(scopeSwitch(mounted, 'Coach').props.on).toBe(true)
  })

  it('shows a saved Coach choice and puts it back when the write is rejected', async () => {
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const requestEnable = vi.fn(async () => ({ ok: true, server: server({ state: 'enabled' }) }))
    install({ draftFromCatalog, requestEnable, setResearchTools: vi.fn(async () => ({ ok: true })) })
    const patch = vi.fn(() => Promise.reject(new Error('write failed')))
    const { mounted } = mount({
      patch,
      settings: settings({ liveCoach: true, liveCoachSources: { other: true, 'spotlight-ref': true } })
    })
    await reachConnected(mounted)
    expect(scopeSwitch(mounted, 'Coach').props.on).toBe(true)
    scopeSwitch(mounted, 'Coach').props.onChange(false)
    await mounted.settle()
    expect(patch).toHaveBeenCalledWith({ liveCoachSources: { other: true, 'spotlight-ref': false } })
    expect(patch.mock.calls[0]![0]).not.toHaveProperty('liveCoach')
    expect(scopeSwitch(mounted, 'Coach').props.on).toBe(true)
  })

  it('keeps a newer Ask choice when an older refusal arrives', async () => {
    const late = deferred<{ ok: false; error: string }>()
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const requestEnable = vi.fn(async () => ({ ok: true, server: server({ state: 'enabled' }) }))
    const setResearchTools = vi
      .fn()
      .mockImplementationOnce(() => late.promise)
      .mockImplementationOnce(async () => ({ ok: true }))
    install({ draftFromCatalog, requestEnable, setResearchTools })
    const { mounted } = mount()
    await reachConnected(mounted)
    scopeSwitch(mounted, 'Ask').props.onChange(true)
    scopeSwitch(mounted, 'Ask').props.onChange(true)
    await mounted.settle()
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(true)
    late.resolve({ ok: false, error: 'not_found' })
    await mounted.settle()
    expect(setResearchTools).toHaveBeenNthCalledWith(1, ID, ['search_references'])
    expect(setResearchTools).toHaveBeenNthCalledWith(2, ID, ['search_references'])
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(true)
  })

  it('puts Ask back to on when turning it off is refused', async () => {
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const requestEnable = vi.fn(async () => ({ ok: true, server: server({ state: 'enabled' }) }))
    let calls = 0
    const setResearchTools = vi.fn(async () => {
      calls += 1
      return calls === 1 ? { ok: true } : { ok: false, error: 'not_found' }
    })
    install({ draftFromCatalog, requestEnable, setResearchTools })
    const { mounted } = mount()
    await reachConnected(mounted)
    scopeSwitch(mounted, 'Ask').props.onChange(true)
    await mounted.settle()
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(true)
    scopeSwitch(mounted, 'Ask').props.onChange(false)
    await mounted.settle()
    expect(setResearchTools).toHaveBeenLastCalledWith(ID, [])
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(true)
  })

  it('puts Ask back to on when turning it off rejects', async () => {
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const requestEnable = vi.fn(async () => ({ ok: true, server: server({ state: 'enabled' }) }))
    let calls = 0
    const setResearchTools = vi.fn(() => {
      calls += 1
      if (calls === 1) return Promise.resolve({ ok: true })
      return Promise.reject(new Error('write failed'))
    })
    install({ draftFromCatalog, requestEnable, setResearchTools })
    const { mounted } = mount()
    await reachConnected(mounted)
    scopeSwitch(mounted, 'Ask').props.onChange(true)
    await mounted.settle()
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(true)
    scopeSwitch(mounted, 'Ask').props.onChange(false)
    await mounted.settle()
    expect(setResearchTools).toHaveBeenLastCalledWith(ID, [])
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(true)
  })

  it('puts Ask back to on when turning it off throws', async () => {
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const requestEnable = vi.fn(async () => ({ ok: true, server: server({ state: 'enabled' }) }))
    let calls = 0
    const setResearchTools = vi.fn(() => {
      calls += 1
      if (calls === 1) return Promise.resolve({ ok: true })
      throw new Error('write failed')
    })
    install({ draftFromCatalog, requestEnable, setResearchTools })
    const { mounted } = mount()
    await reachConnected(mounted)
    scopeSwitch(mounted, 'Ask').props.onChange(true)
    await mounted.settle()
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(true)
    scopeSwitch(mounted, 'Ask').props.onChange(false)
    await mounted.settle()
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(true)
  })

  it('puts Ask back to on when turning it off has no writer', async () => {
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const requestEnable = vi.fn(async () => ({ ok: true, server: server({ state: 'enabled' }) }))
    const setResearchTools = vi.fn(async () => ({ ok: true }))
    const hub: Record<string, unknown> = { draftFromCatalog, requestEnable, setResearchTools }
    install(hub)
    const { mounted } = mount()
    await reachConnected(mounted)
    scopeSwitch(mounted, 'Ask').props.onChange(true)
    await mounted.settle()
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(true)
    delete hub.setResearchTools
    scopeSwitch(mounted, 'Ask').props.onChange(false)
    await mounted.settle()
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(true)
  })

  it('puts Ask back to on when the refusal is not a promise', async () => {
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const requestEnable = vi.fn(async () => ({ ok: true, server: server({ state: 'enabled' }) }))
    let calls = 0
    const setResearchTools = vi.fn(() => {
      calls += 1
      return calls === 1 ? { ok: true } : { ok: false, error: 'not_found' }
    })
    install({ draftFromCatalog, requestEnable, setResearchTools })
    const { mounted } = mount()
    await reachConnected(mounted)
    scopeSwitch(mounted, 'Ask').props.onChange(true)
    await mounted.settle()
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(true)
    scopeSwitch(mounted, 'Ask').props.onChange(false)
    await mounted.settle()
    expect(setResearchTools).toHaveBeenLastCalledWith(ID, [])
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(true)
  })

  it('stays off when Ask is turned off again after a refused turn-off', async () => {
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const requestEnable = vi.fn(async () => ({ ok: true, server: server({ state: 'enabled' }) }))
    let calls = 0
    const setResearchTools = vi.fn(async () => {
      calls += 1
      return calls === 2 ? { ok: false, error: 'not_found' } : { ok: true }
    })
    install({ draftFromCatalog, requestEnable, setResearchTools })
    const { mounted } = mount()
    await reachConnected(mounted)
    scopeSwitch(mounted, 'Ask').props.onChange(true)
    await mounted.settle()
    scopeSwitch(mounted, 'Ask').props.onChange(false)
    await mounted.settle()
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(true)
    scopeSwitch(mounted, 'Ask').props.onChange(false)
    await mounted.settle()
    expect(setResearchTools).toHaveBeenLastCalledWith(ID, [])
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(false)
  })

  it('leaves Ask off when a refused turn-off lands after Back and a new Connect', async () => {
    const late = deferred<{ ok: false; error: string }>()
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const requestEnable = vi.fn(async () => ({ ok: true, server: server({ state: 'enabled' }) }))
    let calls = 0
    const setResearchTools = vi.fn(() => {
      calls += 1
      return calls === 1 ? Promise.resolve({ ok: true }) : late.promise
    })
    install({ draftFromCatalog, requestEnable, setResearchTools })
    const { mounted } = mount()
    await reachConnected(mounted)
    scopeSwitch(mounted, 'Ask').props.onChange(true)
    await mounted.settle()
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(true)
    scopeSwitch(mounted, 'Ask').props.onChange(false)
    labeled(mounted, 'Back').props.onClick()
    await mounted.settle()
    await reachConnected(mounted)
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(false)
    late.resolve({ ok: false, error: 'not_found' })
    await mounted.settle()
    expect(setResearchTools).toHaveBeenLastCalledWith(ID, [])
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(false)
  })

  it('leaves Ask off when a refused turn-off lands after the sheet closes', async () => {
    const late = deferred<{ ok: false; error: string }>()
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const requestEnable = vi.fn(async () => ({ ok: true, server: server({ state: 'enabled' }) }))
    let calls = 0
    const setResearchTools = vi.fn(() => {
      calls += 1
      return calls === 1 ? Promise.resolve({ ok: true }) : late.promise
    })
    install({ draftFromCatalog, requestEnable, setResearchTools })
    const { mounted } = mount()
    await reachConnected(mounted)
    scopeSwitch(mounted, 'Ask').props.onChange(true)
    await mounted.settle()
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(true)
    scopeSwitch(mounted, 'Ask').props.onChange(false)
    mounted.update({ open: false })
    await mounted.settle()
    mounted.update({ open: true })
    await mounted.settle()
    await reachConnected(mounted)
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(false)
    late.resolve({ ok: false, error: 'not_found' })
    await mounted.settle()
    expect(setResearchTools).toHaveBeenLastCalledWith(ID, [])
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(false)
  })

  it('says something went wrong when the catalog call is not on this build', async () => {
    install({})
    const { mounted } = mount()
    mounted.one((el) => el.props['data-tile'] === `catalog:${KEY}`, 'tile').props.onClick()
    await mounted.settle()
    labeled(mounted, 'Test').props.onClick()
    await mounted.settle()
    expect(mounted.text()).toContain('Something went wrong.')
    expect((mounted.tree() as El).props['data-step']).toBe('form')
  })
})
