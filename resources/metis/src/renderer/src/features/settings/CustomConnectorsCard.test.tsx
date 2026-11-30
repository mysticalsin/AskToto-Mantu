import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { mountComponent, textOf, type El } from '../../test-helpers/hook-runtime'
import { CustomConnectionCard, CustomConnectorsCard } from './BrainConnectionsSection'
import { CustomMcpSection } from './CustomMcpSection'
import { defaultConnectorTab, nextConnectorTab } from './custom-connectors'
import { PipedreamConnectionCard } from './PipedreamConnectionCard'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

type Row = PublicSettings['mcpConnections'][number]

function row(id: string, kind: string, connected: boolean): Row {
  return { id, kind, label: id, endpointUrl: '', connected, tools: [], extraHeaders: {} } as unknown as Row
}

function settings(rows: Row[]): PublicSettings {
  return { mcpConnections: rows } as unknown as PublicSettings
}

const mounted: Array<{ unmount(): void }> = []

beforeEach(() => {
  vi.stubGlobal('window', { toto: {} })
})

afterEach(() => {
  for (const entry of mounted) entry.unmount()
  mounted.length = 0
  vi.unstubAllGlobals()
})

describe('defaultConnectorTab', () => {
  it('opens on Pipedream when nothing is set up', () => {
    expect(defaultConnectorTab(settings([]))).toBe('pipedream')
  })

  it('opens on Custom MCP when a custom server is saved and Pipedream is not connected', () => {
    expect(defaultConnectorTab(settings([row('c-1', 'custom', false)]))).toBe('custom')
    expect(defaultConnectorTab(settings([row('c-1', 'custom', true), row('pipedream', 'pipedream', false)]))).toBe(
      'custom'
    )
  })

  it('stays on Pipedream once Pipedream is connected, even with custom servers saved', () => {
    expect(defaultConnectorTab(settings([row('c-1', 'custom', true), row('pipedream', 'pipedream', true)]))).toBe(
      'pipedream'
    )
    expect(defaultConnectorTab(settings([row('pipedream', 'pipedream', true)]))).toBe('pipedream')
  })

  it('ignores other built-in connectors', () => {
    expect(defaultConnectorTab(settings([row('odoo', 'odoo', true), row('hubspot', 'hubspot', false)]))).toBe(
      'pipedream'
    )
  })
})

describe('nextConnectorTab', () => {
  it('moves with the arrow keys, wraps, and honours Home and End', () => {
    expect(nextConnectorTab('pipedream', 'ArrowRight')).toBe('custom')
    expect(nextConnectorTab('custom', 'ArrowRight')).toBe('pipedream')
    expect(nextConnectorTab('pipedream', 'ArrowLeft')).toBe('custom')
    expect(nextConnectorTab('custom', 'ArrowLeft')).toBe('pipedream')
    expect(nextConnectorTab('custom', 'Home')).toBe('pipedream')
    expect(nextConnectorTab('pipedream', 'End')).toBe('custom')
    expect(nextConnectorTab('pipedream', 'Enter')).toBeNull()
  })
})

describe('CustomConnectorsCard', () => {
  const tabs = (card: ReturnType<typeof mountComponent>): El[] => card.all().filter((e) => e.props.role === 'tab')
  const panel = (card: ReturnType<typeof mountComponent>, name: string): El =>
    card.one((e) => e.props.role === 'tabpanel' && e.props['data-connector-panel'] === name, `${name} panel`)

  it('renders a labelled tablist with Pipedream selected by default and both rows in the tree', () => {
    const card = mountComponent(CustomConnectorsCard, { settings: settings([]), patch: vi.fn() })
    mounted.push(card)
    expect(card.text()).toContain('Custom connectors')
    const list = card.one((e) => e.props.role === 'tablist', 'tablist')
    expect(typeof list.props['aria-label']).toBe('string')
    const [pd, custom] = tabs(card)
    expect(textOf(pd)).toBe('Pipedream · 3,000+ apps')
    expect(textOf(custom)).toBe('Custom MCP server')
    expect(pd?.props['aria-selected']).toBe(true)
    expect(custom?.props['aria-selected']).toBe(false)
    expect(pd?.props.tabIndex).toBe(0)
    expect(custom?.props.tabIndex).toBe(-1)
    expect(pd?.props['aria-controls']).toBe(panel(card, 'pipedream').props.id)
    expect(panel(card, 'pipedream').props.hidden).toBe(false)
    expect(panel(card, 'custom').props.hidden).toBe(true)
    // Both rows stay mounted so the inactive one keeps its state and stays findable.
    expect(card.one((e) => e.props['data-connection-row'] === 'pipedream', 'pipedream row')).toBeTruthy()
    expect(card.byType(PipedreamConnectionCard)).toHaveLength(1)
    expect(card.byType(CustomConnectionCard)).toHaveLength(1)
    expect(card.byType(CustomMcpSection)).toHaveLength(1)
  })

  it('opens on Custom MCP when custom servers exist and Pipedream is not connected', () => {
    const card = mountComponent(CustomConnectorsCard, {
      settings: settings([row('c-1', 'custom', false)]),
      patch: vi.fn()
    })
    mounted.push(card)
    const [pd, custom] = tabs(card)
    expect(pd?.props['aria-selected']).toBe(false)
    expect(custom?.props['aria-selected']).toBe(true)
    expect(panel(card, 'custom').props.hidden).toBe(false)
    expect(panel(card, 'pipedream').props.hidden).toBe(true)
  })

  it('switches on click and on arrow keys', async () => {
    const card = mountComponent(CustomConnectorsCard, { settings: settings([]), patch: vi.fn() })
    mounted.push(card)
    tabs(card)[1]?.props.onClick()
    await card.settle()
    expect(tabs(card)[1]?.props['aria-selected']).toBe(true)
    expect(panel(card, 'custom').props.hidden).toBe(false)
    const preventDefault = vi.fn()
    tabs(card)[1]?.props.onKeyDown({ key: 'ArrowRight', preventDefault })
    await card.settle()
    expect(preventDefault).toHaveBeenCalled()
    expect(tabs(card)[0]?.props['aria-selected']).toBe(true)
    expect(panel(card, 'pipedream').props.hidden).toBe(false)
    const ignored = vi.fn()
    tabs(card)[0]?.props.onKeyDown({ key: 'a', preventDefault: ignored })
    await card.settle()
    expect(ignored).not.toHaveBeenCalled()
    expect(tabs(card)[0]?.props['aria-selected']).toBe(true)
  })
})
