import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { mountComponent, textOf } from '../../test-helpers/hook-runtime'
import { CustomConnectionCard } from './BrainConnectionsSection'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const ID = 'c-aabbccddeeff0011'
const connect = vi.fn()
const disconnect = vi.fn()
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
  disconnect.mockReset().mockResolvedValue({ ok: true })
  catalog.mockReset().mockResolvedValue({ ok: true, entries: [] })
  vi.stubGlobal('window', {
    toto: { brainCustomConnect: connect, mcpDisconnect: disconnect, customMcp: { catalog } }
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
    expect(buttons(mount)).toEqual(['Remove', 'Connect', 'Connect'])
    expect(mount.text()).toContain('Disconnected')
  })

  it('says that the company decides instead of the form, and names the rule for IT', async () => {
    catalog.mockResolvedValue({ ok: true, entries: [], ownServersRule: 'customMcp.serverNotListed' })
    const mount = await card(false)
    expect(mount.text()).toContain('Your organisation decides which tool servers can be used')
    expect(mount.text()).toContain('customMcp.serverNotListed')
    expect(mount.all().filter((e) => e.type === 'input')).toEqual([])
    expect(buttons(mount)).toEqual(['Remove'])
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

  it.each([
    ['Disconnect', true, [{ ...settings(false).mcpConnections[0] }]],
    ['Remove', false, []]
  ])('%s asks main and shows the list that main saved', async (name, connected, rows) => {
    const patch = vi.fn()
    const card = mountComponent(CustomConnectionCard, { settings: settings(connected), patch })
    mounted.push(card)
    card.one((e) => e.type === 'button' && textOf(e) === name, name).props.onClick()
    await card.settle()
    expect(disconnect.mock.calls).toEqual([[{ connectionId: ID, remove: !connected }]])
    expect(patch).toHaveBeenCalledWith({ mcpConnections: rows })
  })

  it('offers no Remove while that row connects', async () => {
    let finish: (reply: unknown) => void = () => undefined
    connect.mockReturnValue(new Promise((done) => (finish = done)))
    const card = mountComponent(CustomConnectionCard, { settings: settings(false), patch: vi.fn() })
    mounted.push(card)
    const disabled = (): unknown =>
      card.one((e) => e.type === 'button' && textOf(e) === 'Remove', 'Remove').props.disabled
    expect(disabled()).toBe(false)
    card.one((e) => e.props['data-connect-row'] === ID, 'row Connect').props.onClick()
    await card.settle()
    expect(disabled()).toBe(true)
    finish({ ok: false, error: 'The local program stopped. Connect again.' })
    await card.settle()
    expect(disabled()).toBe(false)
  })

  it('says it when main could not delete the saved key', async () => {
    disconnect.mockResolvedValue({ ok: false, error: 'the stored credentials could not be fully deleted' })
    const card = mountComponent(CustomConnectionCard, { settings: settings(false), patch: vi.fn() })
    mounted.push(card)
    card.one((e) => e.type === 'button' && textOf(e) === 'Remove', 'Remove').props.onClick()
    await card.settle()
    expect(card.text()).toContain('could not be fully deleted')
  })
})
