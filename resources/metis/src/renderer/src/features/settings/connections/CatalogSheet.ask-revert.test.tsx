import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CustomMcpView } from '@shared/custom-mcp'
import type { PublicSettings } from '@shared/ipc'
import type { CatalogSheetTile } from '@shared/mcp-catalog'
import { deferred, mountComponent, type El } from '../../../test-helpers/hook-runtime'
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

describe('Catalog sheet Ask revert', () => {
  it('stays off when a turn-on and the following turn-off both fail', async () => {
    const first = deferred<{ ok: false; error: string }>()
    const second = deferred<{ ok: false; error: string }>()
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const requestEnable = vi.fn(async () => ({ ok: true, server: server({ state: 'enabled' }) }))
    let calls = 0
    const setResearchTools = vi.fn(() => {
      calls += 1
      return calls === 1 ? first.promise : second.promise
    })
    install({ draftFromCatalog, requestEnable, setResearchTools })
    const { mounted } = mount()
    await reachConnected(mounted)
    scopeSwitch(mounted, 'Ask').props.onChange(true)
    scopeSwitch(mounted, 'Ask').props.onChange(false)
    first.resolve({ ok: false, error: 'not_found' })
    second.resolve({ ok: false, error: 'not_found' })
    await mounted.settle()
    expect(setResearchTools).toHaveBeenNthCalledWith(1, ID, ['search_references'])
    expect(setResearchTools).toHaveBeenNthCalledWith(2, ID, [])
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(false)
  })

  it('stays on when a later turn-on fails after an unconfirmed turn-off', async () => {
    const off = deferred<{ ok: false; error: string }>()
    const again = deferred<{ ok: false; error: string }>()
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const requestEnable = vi.fn(async () => ({ ok: true, server: server({ state: 'enabled' }) }))
    let calls = 0
    const setResearchTools = vi.fn(() => {
      calls += 1
      if (calls === 1) return Promise.resolve({ ok: true })
      return calls === 2 ? off.promise : again.promise
    })
    install({ draftFromCatalog, requestEnable, setResearchTools })
    const { mounted } = mount()
    await reachConnected(mounted)
    scopeSwitch(mounted, 'Ask').props.onChange(true)
    await mounted.settle()
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(true)
    scopeSwitch(mounted, 'Ask').props.onChange(false)
    scopeSwitch(mounted, 'Ask').props.onChange(true)
    off.resolve({ ok: false, error: 'not_found' })
    again.resolve({ ok: false, error: 'not_found' })
    await mounted.settle()
    expect(setResearchTools).toHaveBeenNthCalledWith(2, ID, [])
    expect(setResearchTools).toHaveBeenNthCalledWith(3, ID, ['search_references'])
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(true)
  })

  it('stays off when the first Ask write on a new connection fails after Back', async () => {
    const draftFromCatalog = vi.fn(async () => ({ ok: true, server: server() }))
    const requestEnable = vi.fn(async () => ({ ok: true, server: server({ state: 'enabled' }) }))
    let calls = 0
    const setResearchTools = vi.fn(() => {
      calls += 1
      return calls === 1 ? Promise.resolve({ ok: true }) : Promise.resolve({ ok: false, error: 'not_found' })
    })
    install({ draftFromCatalog, requestEnable, setResearchTools })
    const { mounted } = mount()
    await reachConnected(mounted)
    scopeSwitch(mounted, 'Ask').props.onChange(true)
    await mounted.settle()
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(true)
    labeled(mounted, 'Back').props.onClick()
    await mounted.settle()
    await reachConnected(mounted)
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(false)
    scopeSwitch(mounted, 'Ask').props.onChange(true)
    await mounted.settle()
    expect(scopeSwitch(mounted, 'Ask').props.on).toBe(false)
  })
})
