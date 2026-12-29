import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { mountComponent, textOf } from '../../test-helpers/hook-runtime'
import { CustomConnectionCard } from './BrainConnectionsSection'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const ID = 'c-aabbccddeeff0011'
const connect = vi.fn()
const catalog = vi.fn()
const mounted: Array<{ unmount(): void }> = []

function settings(connected: boolean): PublicSettings {
  return {
    mcpConnections: [
      {
        id: ID,
        kind: 'custom',
        label: 'Notes',
        endpointUrl: '',
        connected,
        tools: connected ? ['search'] : [],
        extraHeaders: {},
        commandArgv: ['node', 'server.mjs']
      }
    ]
  } as unknown as PublicSettings
}

beforeEach(() => {
  connect.mockReset()
  catalog.mockReset().mockResolvedValue({ ok: true, entries: [] })
  vi.stubGlobal('window', {
    toto: { brainCustomConnect: connect, mcpDisconnect: vi.fn(), customMcp: { catalog } }
  })
})

afterEach(() => {
  for (const entry of mounted) entry.unmount()
  mounted.length = 0
  vi.unstubAllGlobals()
})

describe("a person's own servers and the company's rule", () => {
  const card = async (connected: boolean) => {
    const mount = mountComponent(CustomConnectionCard, { settings: settings(connected), patch: vi.fn() })
    mounted.push(mount)
    await mount.settle()
    return mount
  }
  const buttons = (mount: Awaited<ReturnType<typeof card>>): string[] =>
    mount
      .all()
      .filter((e) => e.type === 'button')
      .map((e) => textOf(e))

  it('has the form while the company says nothing about tool servers', async () => {
    const mount = await card(false)
    expect(mount.all().filter((e) => e.type === 'input').length).toBeGreaterThan(3)
    expect(buttons(mount)).toEqual(['Connect', 'Connect'])
    expect(mount.text()).toContain('Disconnected')
  })

  it('says that the company decides instead of the form, and names the rule for IT', async () => {
    catalog.mockResolvedValue({ ok: true, entries: [], ownServersRule: 'customMcp.serverNotListed' })
    const mount = await card(false)
    expect(mount.text()).toContain('Your organisation decides which tool servers can be used')
    expect(mount.text()).toContain('customMcp.serverNotListed')
    expect(mount.all().filter((e) => e.type === 'input')).toEqual([])
    expect(buttons(mount)).toEqual([])
    expect(mount.text()).toContain('Blocked by your organisation')
  })

  it('still lets a person disconnect a server that was connected before the rule', async () => {
    catalog.mockResolvedValue({ ok: true, entries: [], ownServersRule: 'customMcp.allow' })
    const mount = await card(true)
    expect(buttons(mount)).toEqual(['Disconnect'])
    expect(mount.text()).toContain('Blocked by your organisation')
  })
})

describe('a saved local program row', () => {
  it('shows Connect when disconnected, and that Connect reconnects the same row id', async () => {
    const patch = vi.fn()
    connect.mockResolvedValue({ ok: true, id: ID, connections: settings(true).mcpConnections })
    const card = mountComponent(CustomConnectionCard, { settings: settings(false), patch })
    mounted.push(card)
    const row = card.one((e) => e.props['data-connection-id'] === ID, 'saved row')
    expect(textOf(row)).toContain('Disconnected')
    const button = card.one(
      (e) => e.type === 'button' && textOf(e) === 'Connect' && e.props['data-connect-row'] === ID,
      'row Connect'
    )
    button.props.onClick()
    await card.settle()
    expect(connect).toHaveBeenCalledTimes(1)
    expect(connect.mock.calls[0]?.[0]).toMatchObject({ connectionId: ID })
    expect(patch).toHaveBeenCalledWith({ mcpConnections: settings(true).mcpConnections })
  })

  it('shows Disconnect and no row Connect while connected', () => {
    const card = mountComponent(CustomConnectionCard, { settings: settings(true), patch: vi.fn() })
    mounted.push(card)
    expect(card.all().filter((e) => e.props['data-connect-row'] === ID)).toHaveLength(0)
    expect(card.text()).toContain('Disconnect')
  })
})
