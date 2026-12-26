import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { mountComponent, textOf } from '../../test-helpers/hook-runtime'
import { CustomConnectionCard } from './BrainConnectionsSection'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const ID = 'c-aabbccddeeff0011'
const connect = vi.fn()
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
  vi.stubGlobal('window', { toto: { brainCustomConnect: connect, mcpDisconnect: vi.fn() } })
})

afterEach(() => {
  for (const entry of mounted) entry.unmount()
  mounted.length = 0
  vi.unstubAllGlobals()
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
