import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CustomMcpToolView, CustomMcpView } from '@shared/custom-mcp'
import type { PublicSettings } from '@shared/ipc'
import { deferred, mountComponent, type El } from '../../../test-helpers/hook-runtime'
import { ManagedChip } from '../../../ui/ManagedChip'
import { Toggle } from '../../../ui/Toggle'
import { CompanyBrainConnectionSlot } from './CompanyBrainConnectionSlot'
import { ConnectionRow } from './ConnectionRow'
import { ConnectionsTab } from './ConnectionsTab'
import { DustConnectionRow } from './DustConnectionRow'

vi.mock('react', async (original) =>
  (await import('../../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

afterEach(() => {
  vi.unstubAllGlobals()
})

const DEALS = `cmcp-${'ab'.repeat(12)}`
const MAIL = `cmcp-${'cd'.repeat(12)}`

function tool(name: string, over: Partial<CustomMcpToolView> = {}): CustomMcpToolView {
  return { name, description: 'd', effect: 'read', allowed: true, research: false, researchable: true, ...over }
}

function server(id: string, over: Partial<CustomMcpView> & { catalogId?: string } = {}): CustomMcpView {
  return {
    id,
    label: id === DEALS ? 'Deals' : 'Mail',
    transport: 'https',
    target: 'mcp.example.test',
    authType: 'none',
    hasSecret: false,
    state: 'enabled',
    health: 'healthy',
    tools: [tool('search'), tool('lookup')],
    ...over
  }
}

function settings(over: Record<string, unknown> = {}): PublicSettings {
  return {
    mcpConnections: [],
    liveCoach: true,
    liveCoachSources: {},
    managedKeys: [],
    ...over
  } as unknown as PublicSettings
}

function install(toto: Record<string, unknown>): void {
  vi.stubGlobal('window', { toto, matchMedia: () => ({ matches: false }) })
}

async function openTab(over: {
  settings?: PublicSettings
  patch?: ReturnType<typeof vi.fn>
  toto?: Record<string, unknown>
  clearKey?: (provider: 'dust') => Promise<void>
  refresh?: () => Promise<void>
} = {}) {
  const patch = over.patch ?? vi.fn(async () => settings())
  const setResearchTools = vi.fn(async () => ({ ok: true }))
  const remove = vi.fn(async () => ({ ok: true }))
  const mcpDisconnect = vi.fn(async () => ({ ok: true }))
  const disconnect = vi.fn(async () => ({ ok: true }))
  install({
    customMcp: {
      list: async () => ({ ok: true, servers: [] }),
      catalog: async () => ({ ok: true, entries: [] }),
      setResearchTools,
      remove
    },
    m365: { status: async () => ({ ok: false }), disconnect },
    operatorStatus: async () => ({ mcpServers: [] }),
    liveCoach: { sourcesList: async () => [] },
    mcpDisconnect,
    ...(over.toto ?? {})
  })
  const mounted = mountComponent(ConnectionsTab as never, {
    settings: over.settings ?? settings(),
    patch,
    ...(over.clearKey ? { clearKey: over.clearKey } : {}),
    ...(over.refresh ? { refresh: over.refresh } : {})
  } as never)
  await mounted.settle()
  return { mounted, patch, setResearchTools, remove, mcpDisconnect, disconnect }
}

function rowEl(mounted: ReturnType<typeof mountComponent>, id: string): El {
  return mounted.one((el) => el.type === ConnectionRow && el.props.row.id === id, id)
}

describe('Connections tab', () => {
  it('turns Ask on for every researchable tool and off for none', async () => {
    const spy = vi.fn(async () => ({ ok: true }))
    const { mounted } = await openTab({
      toto: {
        customMcp: {
          list: async () => ({
            ok: true,
            servers: [server(DEALS, { tools: [tool('search'), tool('lookup', { research: true })] })]
          }),
          catalog: async () => ({ ok: true, entries: [] }),
          setResearchTools: spy,
          remove: vi.fn()
        }
      }
    })
    const row = rowEl(mounted, DEALS)
    expect(row.props.row.ask.on).toBe(false)
    expect(row.props.row.researchableTools).toEqual(['search', 'lookup'])
    row.props.onAsk(true)
    expect(spy).toHaveBeenCalledWith(DEALS, ['search', 'lookup'])
    row.props.onAsk(false)
    expect(spy).toHaveBeenLastCalledWith(DEALS, [])
  })

  it('shows Ask on after the list reports the saved tools', async () => {
    let research = false
    const spy = vi.fn(async (_id: string, tools: string[]) => {
      research = tools.length > 0
      return { ok: true }
    })
    const { mounted } = await openTab({
      toto: {
        customMcp: {
          list: async () => ({
            ok: true,
            servers: [server(DEALS, { tools: [tool('search', { research })] })]
          }),
          catalog: async () => ({ ok: true, entries: [] }),
          setResearchTools: spy,
          remove: vi.fn()
        }
      }
    })
    expect(rowEl(mounted, DEALS).props.row.ask.on).toBe(false)
    rowEl(mounted, DEALS).props.onAsk(true)
    await mounted.settle()
    expect(spy).toHaveBeenCalledWith(DEALS, ['search'])
    expect(rowEl(mounted, DEALS).props.row.ask.on).toBe(true)
  })

  it('merges a Coach switch into liveCoachSources and leaves the other keys', async () => {
    const { mounted, patch } = await openTab({
      settings: settings({ liveCoachSources: { other: true } }),
      toto: {
        customMcp: {
          list: async () => ({
            ok: true,
            servers: [server(DEALS, { catalogId: 'spotlight-ref', label: 'Field notes', transport: 'stdio' })]
          }),
          catalog: async () => ({ ok: true, entries: [] }),
          setResearchTools: vi.fn(),
          remove: vi.fn()
        }
      }
    })
    const row = rowEl(mounted, DEALS)
    expect(row.props.row.coachSlot).toBe(true)
    expect(row.props.row.name).toBe('Field notes')
    expect(row.props.coachOn).toBe(false)
    row.props.onCoach(true)
    expect(patch).toHaveBeenCalledWith({ liveCoachSources: { other: true, 'spotlight-ref': true } })
    expect(patch.mock.calls[0]![0]).not.toHaveProperty('liveCoach')
  })

  it('disables Coach while the coach is off and never turns the coach on', async () => {
    const { mounted, patch } = await openTab({
      settings: settings({ liveCoach: false }),
      toto: {
        customMcp: {
          list: async () => ({ ok: true, servers: [server(DEALS)] }),
          catalog: async () => ({ ok: true, entries: [] }),
          setResearchTools: vi.fn(),
          remove: vi.fn()
        }
      }
    })
    const row = rowEl(mounted, DEALS)
    expect(row.props.row.coach).toMatchObject({ disabled: true, reason: 'coach-off' })
    row.props.onCoach(true)
    expect(patch).not.toHaveBeenCalled()
    const view = mountComponent(ConnectionRow as never, row.props as never)
    expect(view.text()).toContain('Coach is off')
    const coach = view.one((el) => el.type === Toggle && el.props.ariaLabel === 'Deals: Coach', 'coach')
    expect(coach.props.disabled).toBe(true)
    coach.props.onChange(true)
    expect(patch).not.toHaveBeenCalled()
  })

  it('requires a second Remove click and calls the api for that kind', async () => {
    const remove = vi.fn(async () => ({ ok: true }))
    const mcpDisconnect = vi.fn(async () => ({ ok: true }))
    const disconnect = vi.fn(async () => ({ ok: true }))
    const { mounted } = await openTab({
      settings: settings({
        mcpConnections: [
          {
            id: 'clickup',
            kind: 'clickup',
            label: 'ClickUp',
            endpointUrl: 'https://mcp.clickup.test/mcp',
            connected: true,
            tools: ['create_task'],
            extraHeaders: {}
          }
        ]
      }),
      toto: {
        customMcp: {
          list: async () => ({ ok: true, servers: [server(DEALS)] }),
          catalog: async () => ({ ok: true, entries: [] }),
          setResearchTools: vi.fn(),
          remove
        },
        m365: { status: async () => ({ ok: true, view: { status: 'connected', grantedScopes: [] } }), disconnect },
        mcpDisconnect,
        operatorStatus: async () => ({
          mcpServers: [{ id: 'hubspot', kind: 'crm', label: 'HubSpot', tools: ['search'] }]
        })
      }
    })
    const confirm = async (id: string, api: ReturnType<typeof vi.fn>): Promise<void> => {
      const before = api.mock.calls.length
      const name = rowEl(mounted, id).props.row.name as string
      const view = mountComponent(ConnectionRow as never, rowEl(mounted, id).props as never)
      view.one((el) => el.props['aria-label'] === `Details for ${name}`, 'details').props.onClick()
      await view.settle()
      const removes = (): El[] => view.all().filter((el) => el.props['aria-label'] === `Remove ${name}`)
      expect(removes()).toHaveLength(1)
      removes()[0]!.props.onClick()
      await view.settle()
      expect(api.mock.calls.length).toBe(before)
      const again = view.all().filter((el) => el.props['aria-label'] === `Remove ${name}`)
      again[0]!.props.onClick()
      await view.settle()
      expect(api.mock.calls.length).toBe(before + 1)
    }
    await confirm(DEALS, remove)
    expect(remove).toHaveBeenCalledWith(DEALS)
    await confirm('clickup', mcpDisconnect)
    expect(mcpDisconnect).toHaveBeenCalledWith({ connectionId: 'clickup' })
    await confirm('m365', disconnect)
    expect(disconnect).toHaveBeenCalledWith()
    const operator = mountComponent(ConnectionRow as never, rowEl(mounted, 'operator:hubspot').props as never)
    operator.one((el) => String(el.props['aria-label']).startsWith('Details for'), 'details').props.onClick()
    await operator.settle()
    expect(operator.all().some((el) => String(el.props['aria-label']).startsWith('Remove'))).toBe(false)
    rowEl(mounted, 'operator:hubspot').props.onRemove()
    expect(remove).toHaveBeenCalledTimes(1)
    expect(mcpDisconnect).toHaveBeenCalledTimes(1)
  })

  it('locks a managed Coach chip and shows the managed indicator', async () => {
    const { mounted, patch } = await openTab({
      settings: settings({
        managedKeys: ['liveCoachSources'],
        liveCoachSources: { clickup: true },
        mcpConnections: [
          {
            id: 'clickup',
            kind: 'clickup',
            label: 'ClickUp',
            endpointUrl: '',
            connected: true,
            tools: [],
            extraHeaders: {}
          }
        ]
      })
    })
    const row = rowEl(mounted, 'clickup')
    expect(row.props.row.coach).toMatchObject({ locked: true, disabled: true, on: true })
    row.props.onCoach(false)
    expect(patch).not.toHaveBeenCalled()
    const view = mountComponent(ConnectionRow as never, row.props as never)
    const chip = view.one((el) => el.type === ManagedChip, 'managed')
    const chipView = mountComponent(ManagedChip as never, chip.props as never)
    expect(chipView.text()).toContain('Managed by your organization')
    const coach = view.one((el) => el.type === Toggle && el.props.ariaLabel === 'ClickUp: Coach', 'coach')
    expect(coach.props.disabled).toBe(true)
  })

  it('keeps the last Coach intent when a stale save echoes', async () => {
    const saves: ReturnType<typeof deferred<PublicSettings>>[] = []
    const patch = vi.fn(() => {
      const gate = deferred<PublicSettings>()
      saves.push(gate)
      return gate.promise
    })
    const { mounted } = await openTab({
      patch,
      settings: settings({
        mcpConnections: [
          {
            id: 'clickup',
            kind: 'clickup',
            label: 'ClickUp',
            endpointUrl: '',
            connected: true,
            tools: [],
            extraHeaders: {}
          }
        ]
      }),
      toto: {
        customMcp: {
          list: async () => ({ ok: true, servers: [server(DEALS), server(MAIL)] }),
          catalog: async () => ({ ok: true, entries: [] }),
          setResearchTools: vi.fn(),
          remove: vi.fn()
        }
      }
    })
    const flip = (id: string, on: boolean): void => {
      rowEl(mounted, id).props.onCoach(on)
    }
    flip(DEALS, true)
    flip(MAIL, true)
    flip(DEALS, false)
    flip(DEALS, true)
    mounted.update({
      settings: settings({
        liveCoachSources: { [DEALS]: true },
        mcpConnections: [
          {
            id: 'clickup',
            kind: 'clickup',
            label: 'ClickUp',
            endpointUrl: '',
            connected: true,
            tools: [],
            extraHeaders: {}
          }
        ]
      })
    } as never)
    saves[0]?.resolve(settings())
    await mounted.settle()
    mounted.update({
      settings: settings({
        liveCoachSources: {},
        mcpConnections: [
          {
            id: 'clickup',
            kind: 'clickup',
            label: 'ClickUp',
            endpointUrl: '',
            connected: true,
            tools: [],
            extraHeaders: {}
          }
        ]
      })
    } as never)
    saves[1]?.resolve(settings())
    await mounted.settle()
    flip('clickup', true)
    expect(patch).toHaveBeenLastCalledWith({
      liveCoachSources: { [DEALS]: true, [MAIL]: true, clickup: true }
    })
    expect(rowEl(mounted, DEALS).props.coachOn).toBe(true)
  })

  it('puts the Coach switch back when the save is rejected', async () => {
    const patch = vi.fn(() => Promise.reject(new Error('write failed')))
    const { mounted } = await openTab({
      patch,
      settings: settings({
        liveCoachSources: { clickup: true },
        mcpConnections: [
          {
            id: 'clickup',
            kind: 'clickup',
            label: 'ClickUp',
            endpointUrl: '',
            connected: true,
            tools: [],
            extraHeaders: {}
          }
        ]
      })
    })
    expect(rowEl(mounted, 'clickup').props.coachOn).toBe(true)
    rowEl(mounted, 'clickup').props.onCoach(false)
    expect(patch).toHaveBeenCalledWith({ liveCoachSources: { clickup: false } })
    await mounted.settle()
    expect(rowEl(mounted, 'clickup').props.coachOn).toBe(true)
  })

  it('places Dust, then the company brain slot, then each connection row', async () => {
    const clearKey = vi.fn(async () => {})
    const refresh = vi.fn(async () => {})
    const { mounted } = await openTab({
      clearKey,
      refresh,
      toto: {
        customMcp: {
          list: async () => ({ ok: true, servers: [server(DEALS)] }),
          catalog: async () => ({ ok: true, entries: [] }),
          setResearchTools: vi.fn(async () => ({ ok: true })),
          remove: vi.fn(async () => ({ ok: true }))
        }
      }
    })
    const all = mounted.all()
    const dustAt = all.findIndex((el) => el.type === DustConnectionRow)
    const slotAt = all.findIndex((el) => el.type === CompanyBrainConnectionSlot)
    const rowAt = all.findIndex((el) => el.type === ConnectionRow)
    expect(dustAt).toBeGreaterThan(-1)
    expect(slotAt).toBeGreaterThan(dustAt)
    expect(rowAt).toBeGreaterThan(slotAt)
    expect(all[dustAt]?.props.clearKey).toBe(clearKey)
    expect(all[dustAt]?.props.refresh).toBe(refresh)
    expect(mounted.text()).toContain('Dust')
    expect(mounted.text()).not.toContain('No other connections yet.')
  })

  it('still mounts Dust when the key clearer is omitted', async () => {
    const { mounted } = await openTab()
    expect(mounted.byType(DustConnectionRow)).toHaveLength(1)
    expect(mounted.byType(CompanyBrainConnectionSlot)).toHaveLength(1)
    const dust = mounted.byType(DustConnectionRow)[0]
    expect(typeof dust?.props.clearKey).toBe('function')
    expect(typeof dust?.props.refresh).toBe('function')
  })

  it('shows the empty line only after the list has loaded', async () => {
    const gate = deferred<{ ok: boolean; servers: unknown[] }>()
    install({
      customMcp: { list: () => gate.promise, catalog: async () => ({ ok: true, entries: [] }) },
      m365: { status: async () => ({ ok: false }) },
      operatorStatus: async () => ({ mcpServers: [] }),
      liveCoach: { sourcesList: async () => [] }
    })
    const mounted = mountComponent(ConnectionsTab as never, { settings: settings(), patch: vi.fn() } as never)
    expect(mounted.text()).toContain('Dust')
    expect(mounted.text()).not.toContain('No other connections yet.')
    gate.resolve({ ok: true, servers: [] })
    await mounted.settle()
    const text = mounted.text()
    expect(text).toContain('No other connections yet.')
    expect(text.indexOf('Dust')).toBeLessThan(text.indexOf('No other connections yet.'))
    expect(mounted.all().some((el) => el.props.children === 'Add' || el.props['aria-label'] === 'Add')).toBe(true)
  })
})
