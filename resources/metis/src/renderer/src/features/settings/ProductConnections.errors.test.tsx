/**
 * A thrown Test, Save, Connect or Disconnect must show a fixed error and leave the card idle.
 * Idle means the busy phase is gone: the action button can be used again and the spinner is gone.
 * The thrown text is not rendered. It can carry an endpoint or a key.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { InlineOrb } from '../../components/AgentStatus'
import { deferred, mountComponent, textOf, type El, type Mounted } from '../../test-helpers/hook-runtime'
import { ClickupCard, McpConnectionCard, PlaneCard } from './ProductConnections'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const mcpTestConnection = vi.fn()
const mcpSaveConnection = vi.fn()
const mcpDisconnect = vi.fn()
const mcpClickupConnect = vi.fn()
const operatorStatus = vi.fn()
const mounted: Array<{ unmount(): void }> = []

type Card = Mounted<Record<string, unknown>>

function settings(connections: PublicSettings['mcpConnections'] = []): PublicSettings {
  return { mcpConnections: connections } as PublicSettings
}

function track<T extends { unmount(): void }>(value: T): T {
  mounted.push(value)
  return value
}

function button(card: Card, label: string): El {
  return card.one((e) => e.type === 'button' && textOf(e).includes(label), label)
}

function spinning(card: Card): boolean {
  return card.all().some((e) => e.type === InlineOrb)
}

function polo(patch = vi.fn(), connections: PublicSettings['mcpConnections'] = []) {
  const card = track(
    mountComponent(McpConnectionCard, {
      settings: settings(connections),
      patch,
      kind: 'bidstack',
      defaultLabel: 'Polo',
      title: 'Polo',
      desc: 'Sends a recap.',
      endpointPlaceholder: 'https://example.invalid/mcp',
      apiKeyHint: 'key'
    })
  )
  return { card, patch }
}

async function openPolo(card: Card): Promise<void> {
  button(card, 'Set up').props.onClick()
  await card.settle()
}

async function fillPolo(card: Card): Promise<void> {
  await openPolo(card)
  card.one((e) => e.type === 'input' && e.props.placeholder === 'https://example.invalid/mcp', 'url').props.onChange({
    target: { value: 'https://example.invalid/mcp' }
  })
  card.one((e) => e.type === 'input' && e.props.type === 'password', 'key').props.onChange({
    target: { value: 'fixture-key' }
  })
  await card.settle()
}

function clickup(patch = vi.fn(), connections: PublicSettings['mcpConnections'] = []) {
  const shell = track(mountComponent(ClickupCard, { settings: settings(connections), patch }))
  const el = shell.one((e) => typeof e.type === 'function', 'ClickUp card')
  const card = track(mountComponent(el.type as (props: Record<string, unknown>) => JSX.Element, el.props))
  return { card, patch }
}

const poloLink: PublicSettings['mcpConnections'][number] = {
  id: 'bidstack',
  kind: 'bidstack',
  label: 'Polo',
  endpointUrl: 'https://example.invalid/mcp',
  connected: true,
  tools: [],
  extraHeaders: {}
}

const clickupLink: PublicSettings['mcpConnections'][number] = {
  id: 'clickup',
  kind: 'clickup',
  label: 'ClickUp',
  endpointUrl: 'https://mcp.clickup.com/mcp',
  connected: true,
  tools: [],
  extraHeaders: {}
}

function cardRoot(card: Card): El {
  return card.one((e) => e.type === 'div' && String(e.props.className).includes('rounded-[10px]'), 'card')
}

async function openAdvanced(card: Card): Promise<void> {
  button(card, 'Advanced').props.onClick()
  await card.settle()
  card.one((e) => e.type === 'input' && e.props.type === 'password', 'key').props.onChange({
    target: { value: 'fixture-key' }
  })
  await card.settle()
}

beforeEach(() => {
  mcpTestConnection.mockReset()
  mcpSaveConnection.mockReset()
  mcpDisconnect.mockReset()
  mcpClickupConnect.mockReset()
  operatorStatus.mockReset()
  operatorStatus.mockResolvedValue({ integrations: [], mcpServers: [] })
  vi.stubGlobal('window', {
    toto: { mcpTestConnection, mcpSaveConnection, mcpDisconnect, mcpClickupConnect, operatorStatus }
  })
})

afterEach(() => {
  for (const entry of mounted) entry.unmount()
  mounted.length = 0
  vi.unstubAllGlobals()
})

describe('McpConnectionCard thrown calls', () => {
  it('a rejected test call renders the error and leaves the card idle', async () => {
    mcpTestConnection.mockRejectedValue(new Error('fixture-token https://user:secret@example.invalid/mcp'))
    const { card } = polo()
    await fillPolo(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    const alert = card.one((e) => e.props.role === 'alert', 'alert')
    expect(textOf(alert)).toBe('Could not connect. Try again.')
    expect(card.text()).not.toContain('fixture-token')
    expect(card.text()).not.toContain('secret@')
    expect(spinning(card)).toBe(false)
    expect(button(card, 'Test connection').props.disabled).toBe(false)
  })

  it('a test call that resolves to nothing renders the error and leaves the card idle', async () => {
    mcpTestConnection.mockResolvedValue(undefined)
    const { card } = polo()
    await fillPolo(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not connect. Try again.')
    expect(spinning(card)).toBe(false)
    expect(button(card, 'Test connection').props.disabled).toBe(false)
  })

  it('a test result whose tool list is not a string array does not crash', async () => {
    mcpTestConnection.mockResolvedValue({ ok: true, tools: 'alpha' })
    const { card } = polo()
    await fillPolo(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    expect(card.text()).toMatch(/reported no tools/)
    expect(card.text()).not.toContain('alpha')
    expect(spinning(card)).toBe(false)
    expect(button(card, 'Save').props.disabled).toBe(false)
  })

  it('a test refusal whose error is not text uses the fixed sentence', async () => {
    mcpTestConnection.mockResolvedValue({ ok: false, error: { leak: 'fixture-token' } })
    const { card } = polo()
    await fillPolo(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not connect.')
    expect(card.text()).not.toContain('fixture-token')
    expect(spinning(card)).toBe(false)
    expect(button(card, 'Test connection').props.disabled).toBe(false)
  })

  it('a blank test refusal uses the fixed sentence', async () => {
    mcpTestConnection.mockResolvedValue({ ok: false, error: '   ' })
    const { card } = polo()
    await fillPolo(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not connect.')
    expect(spinning(card)).toBe(false)
  })

  it('a test result drops tool names that are not strings', async () => {
    mcpTestConnection.mockResolvedValue({ ok: true, tools: ['alpha', 1] })
    const { card } = polo()
    await fillPolo(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    expect(card.text()).toContain('Found 1 tool: alpha')
    expect(card.text()).not.toContain('alpha,1')
    expect(spinning(card)).toBe(false)
  })

  it('a rejected save renders the error and leaves the card idle', async () => {
    mcpTestConnection.mockResolvedValue({ ok: true, tools: ['alpha'] })
    mcpSaveConnection.mockRejectedValue(new Error('fixture-token'))
    const { card } = polo()
    await fillPolo(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    button(card, 'Save').props.onClick()
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe(
      'Could not save the connection. Try again.'
    )
    expect(card.text()).not.toContain('fixture-token')
    expect(spinning(card)).toBe(false)
    expect(button(card, 'Test connection').props.disabled).toBe(false)
  })

  it('a save refusal whose error is not text uses the fixed sentence', async () => {
    mcpTestConnection.mockResolvedValue({ ok: true, tools: ['alpha'] })
    mcpSaveConnection.mockResolvedValue({ ok: false, error: { leak: 'fixture-token' } })
    const { card } = polo()
    await fillPolo(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    button(card, 'Save').props.onClick()
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not save the connection.')
    expect(card.text()).not.toContain('fixture-token')
    expect(spinning(card)).toBe(false)
    expect(button(card, 'Test connection').props.disabled).toBe(false)
  })

  it('keeps the saving state when the endpoint changes during a save', async () => {
    const pending = deferred<{ ok: boolean; error: string }>()
    mcpTestConnection.mockResolvedValue({ ok: true, tools: ['alpha'] })
    mcpSaveConnection.mockReturnValue(pending.promise)
    const { card } = polo()
    await fillPolo(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    button(card, 'Save').props.onClick()
    await card.settle()
    card.one((e) => e.type === 'input' && e.props.placeholder === 'https://example.invalid/mcp', 'url').props.onChange({
      target: { value: 'https://other.example.invalid/mcp' }
    })
    await card.settle()
    expect(spinning(card)).toBe(true)
    expect(button(card, 'Test connection').props.disabled).toBe(true)
    pending.resolve({ ok: false, error: 'Could not save the connection.' })
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not save the connection.')
    expect(spinning(card)).toBe(false)
    expect(button(card, 'Test connection').props.disabled).toBe(false)
  })

  it('a save that lands but whose screen update throws leaves the card idle', async () => {
    mcpTestConnection.mockResolvedValue({ ok: true, tools: ['alpha'] })
    mcpSaveConnection.mockResolvedValue({ ok: true, tools: ['alpha'] })
    const patch = vi.fn(async () => {
      throw new Error('fixture-token')
    })
    const { card } = polo(patch)
    await fillPolo(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    button(card, 'Save').props.onClick()
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe(
      'Saved, but the screen could not update. Try again.'
    )
    expect(card.text()).not.toContain('fixture-token')
    expect(spinning(card)).toBe(false)
    expect(button(card, 'Test connection').props.disabled).toBe(false)
  })

  it('ignores a test result that arrives after the endpoint changes', async () => {
    const pending = deferred<{ ok: boolean; tools: string[] }>()
    mcpTestConnection.mockReturnValue(pending.promise)
    const { card } = polo()
    await fillPolo(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    card.one((e) => e.type === 'input' && e.props.placeholder === 'https://example.invalid/mcp', 'url').props.onChange({
      target: { value: 'https://other.example.invalid/mcp' }
    })
    await card.settle()
    pending.resolve({ ok: true, tools: ['stale-tool'] })
    await card.settle()
    expect(card.text()).not.toContain('stale-tool')
    expect(button(card, 'Save').props.disabled).toBe(true)
    expect(spinning(card)).toBe(false)
  })

  it('ignores a test result that arrives after Cancel', async () => {
    const pending = deferred<{ ok: boolean; tools: string[] }>()
    mcpTestConnection.mockReturnValue(pending.promise)
    const { card } = polo()
    await fillPolo(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    button(card, 'Cancel').props.onClick()
    await card.settle()
    pending.resolve({ ok: true, tools: ['stale-tool'] })
    await card.settle()
    button(card, 'Set up').props.onClick()
    await card.settle()
    expect(card.text()).not.toContain('stale-tool')
    expect(card.text()).not.toContain('Could not connect')
  })

  it('a rejected disconnect renders the error and does not change settings', async () => {
    mcpDisconnect.mockRejectedValue(new Error('fixture-token'))
    const patch = vi.fn()
    const { card } = polo(patch, [poloLink])
    button(card, 'Disconnect').props.onClick()
    await card.settle()
    expect(patch).not.toHaveBeenCalled()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not disconnect. Try again.')
    expect(card.text()).not.toContain('fixture-token')
    expect(card.text()).toContain('Connected')
  })

  it('a disconnect that lands but whose screen update throws leaves an error', async () => {
    mcpDisconnect.mockResolvedValue({ ok: true })
    const patch = vi.fn(async () => {
      throw new Error('fixture-token')
    })
    const { card } = polo(patch, [poloLink])
    button(card, 'Disconnect').props.onClick()
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe(
      'Disconnected, but the screen could not update. Try again.'
    )
    expect(card.text()).not.toContain('fixture-token')
  })

  it('a disconnect refusal that is not text uses the fixed sentence and still shows a handler sentence', async () => {
    mcpDisconnect.mockResolvedValue({ ok: false, error: { leak: 'fixture-token' } })
    const patch = vi.fn()
    const { card } = polo(patch, [poloLink])
    button(card, 'Disconnect').props.onClick()
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe(
      'Disconnected, but the stored key could not be removed.'
    )
    expect(card.text()).not.toContain('fixture-token')
    expect(card.text()).not.toContain('leak')
    expect(spinning(card)).toBe(false)
    card.unmount()

    mcpDisconnect.mockResolvedValue({
      ok: false,
      error: 'Disconnected, but the stored Polo credentials could not be fully deleted — remove them manually.'
    })
    const again = polo(vi.fn(), [poloLink])
    button(again.card, 'Disconnect').props.onClick()
    await again.card.settle()
    expect(textOf(again.card.one((e) => e.props.role === 'alert', 'alert'))).toBe(
      'Disconnected, but the stored Polo credentials could not be fully deleted — remove them manually.'
    )
  })

  it('a blank disconnect refusal uses the fixed sentence', async () => {
    mcpDisconnect.mockResolvedValue({ ok: false, error: '   ' })
    const { card } = polo(vi.fn(), [poloLink])
    button(card, 'Disconnect').props.onClick()
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe(
      'Disconnected, but the stored key could not be removed.'
    )
    expect(spinning(card)).toBe(false)
  })

  it('marks the card busy while a test is running and idle after it fails', async () => {
    const pending = deferred<{ ok: boolean }>()
    mcpTestConnection.mockReturnValue(pending.promise)
    const { card } = polo()
    await fillPolo(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    expect(cardRoot(card).props['aria-busy']).toBe(true)
    expect(spinning(card)).toBe(true)
    pending.reject(new Error('fixture-token'))
    await card.settle()
    expect(cardRoot(card).props['aria-busy']).toBe(false)
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not connect. Try again.')
    expect(card.text()).not.toContain('fixture-token')
    expect(spinning(card)).toBe(false)
  })

  it('a second Polo save does not start while the first is still running', async () => {
    const pending = deferred<{ ok: boolean; tools: string[] }>()
    mcpTestConnection.mockResolvedValue({ ok: true, tools: ['alpha'] })
    mcpSaveConnection.mockReturnValue(pending.promise)
    const { card } = polo()
    await fillPolo(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    button(card, 'Save').props.onClick()
    button(card, 'Save').props.onClick()
    expect(mcpSaveConnection).toHaveBeenCalledTimes(1)
    pending.resolve({ ok: true, tools: ['alpha'] })
    await card.settle()
    expect(mcpSaveConnection).toHaveBeenCalledTimes(1)
    expect(cardRoot(card).props['aria-busy']).toBe(false)
  })

  it('a Polo test does not start while a save is still running', async () => {
    const pending = deferred<{ ok: boolean }>()
    mcpTestConnection.mockResolvedValue({ ok: true, tools: ['alpha'] })
    mcpSaveConnection.mockReturnValue(pending.promise)
    const { card } = polo()
    await fillPolo(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    button(card, 'Save').props.onClick()
    await card.settle()
    expect(button(card, 'Test connection').props.disabled).toBe(true)
    button(card, 'Test connection').props.onClick()
    expect(mcpTestConnection).toHaveBeenCalledTimes(1)
    pending.resolve({ ok: false, error: 'Could not save the connection.' })
    await card.settle()
    expect(mcpTestConnection).toHaveBeenCalledTimes(1)
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not save the connection.')
  })

  it('a second Polo disconnect does not start while the first is still running', async () => {
    const pending = deferred<{ ok: boolean }>()
    mcpDisconnect.mockReturnValue(pending.promise)
    const { card } = polo(vi.fn(), [poloLink])
    button(card, 'Disconnect').props.onClick()
    button(card, 'Disconnect').props.onClick()
    expect(mcpDisconnect).toHaveBeenCalledTimes(1)
    await card.settle()
    expect(button(card, 'Disconnect').props.disabled).toBe(true)
    expect(cardRoot(card).props['aria-busy']).toBe(true)
    pending.resolve({ ok: true })
    await card.settle()
    expect(mcpDisconnect).toHaveBeenCalledTimes(1)
    expect(cardRoot(card).props['aria-busy']).toBe(false)
  })

  it('a Polo disconnect that is still running ignores Reconnect', async () => {
    const pending = deferred<{ ok: boolean }>()
    mcpDisconnect.mockReturnValue(pending.promise)
    const { card } = polo(vi.fn(), [poloLink])
    button(card, 'Disconnect').props.onClick()
    button(card, 'Reconnect').props.onClick()
    await card.settle()
    expect(button(card, 'Reconnect').props.disabled).toBe(true)
    expect(card.all().some((e) => e.type === 'input')).toBe(false)
    expect(cardRoot(card).props['aria-busy']).toBe(true)
    button(card, 'Reconnect').props.onClick()
    expect(card.all().some((e) => e.type === 'input')).toBe(false)
    pending.resolve({ ok: true })
    await card.settle()
    expect(cardRoot(card).props['aria-busy']).toBe(false)
  })
})

describe('built-in product card thrown calls', () => {
  it('a rejected ClickUp connect renders the error and leaves the card idle', async () => {
    mcpClickupConnect.mockRejectedValue(new Error('fixture-token'))
    const { card } = clickup()
    button(card, 'Connect').props.onClick()
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not connect ClickUp. Try again.')
    expect(card.text()).not.toContain('fixture-token')
    expect(card.text()).not.toContain('Waiting for ClickUp')
    expect(button(card, 'Connect').props.disabled).toBe(false)
    expect(spinning(card)).toBe(false)
  })

  it('a ClickUp connect refusal whose error is not text uses the fixed sentence', async () => {
    mcpClickupConnect.mockResolvedValue({ ok: false, error: { leak: 'fixture-token' } })
    const { card } = clickup()
    button(card, 'Connect').props.onClick()
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not connect ClickUp.')
    expect(card.text()).not.toContain('fixture-token')
    expect(card.text()).not.toContain('Waiting for ClickUp')
    expect(button(card, 'Connect').props.disabled).toBe(false)
    expect(spinning(card)).toBe(false)
  })

  it('a ClickUp connect that resolves to nothing renders the error and leaves the card idle', async () => {
    mcpClickupConnect.mockResolvedValue(undefined)
    const { card } = clickup()
    button(card, 'Connect').props.onClick()
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not connect ClickUp. Try again.')
    expect(card.text()).not.toContain('Waiting for ClickUp')
    expect(button(card, 'Connect').props.disabled).toBe(false)
  })

  it('a ClickUp connect that lands but whose screen update throws leaves the card idle', async () => {
    mcpClickupConnect.mockResolvedValue({ ok: true, tools: ['alpha'] })
    const patch = vi.fn(async () => {
      throw new Error('fixture-token')
    })
    const { card } = clickup(patch)
    button(card, 'Connect').props.onClick()
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe(
      'Connected, but the screen could not update. Try again.'
    )
    expect(card.text()).not.toContain('fixture-token')
    expect(card.text()).not.toContain('Waiting for ClickUp')
    expect(spinning(card)).toBe(false)
  })

  it('a rejected ClickUp test renders the error and leaves the card idle', async () => {
    mcpTestConnection.mockRejectedValue(new Error('fixture-token'))
    const { card } = clickup()
    await openAdvanced(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not connect. Try again.')
    expect(card.text()).not.toContain('fixture-token')
    expect(spinning(card)).toBe(false)
    expect(button(card, 'Test connection').props.disabled).toBe(false)
  })

  it('ignores a ClickUp test result that arrives after the key changes', async () => {
    const pending = deferred<{ ok: boolean; tools: string[] }>()
    mcpTestConnection.mockReturnValue(pending.promise)
    const { card } = clickup()
    await openAdvanced(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    card.one((e) => e.type === 'input' && e.props.type === 'password', 'key').props.onChange({
      target: { value: 'replacement-key' }
    })
    await card.settle()
    pending.resolve({ ok: true, tools: ['stale-tool'] })
    await card.settle()
    expect(card.text()).not.toContain('stale-tool')
    expect(button(card, 'Save').props.disabled).toBe(true)
    expect(spinning(card)).toBe(false)
  })

  it('keeps waiting for ClickUp when an older test result arrives', async () => {
    const testPending = deferred<{ ok: boolean; tools: string[] }>()
    const connectPending = deferred<{ ok: boolean; tools: string[] }>()
    mcpTestConnection.mockReturnValue(testPending.promise)
    mcpClickupConnect.mockReturnValue(connectPending.promise)
    const { card } = clickup()
    await openAdvanced(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    button(card, 'Connect').props.onClick()
    await card.settle()
    testPending.resolve({ ok: true, tools: ['stale-tool'] })
    await card.settle()
    expect(card.text()).not.toContain('stale-tool')
    expect(card.text()).toContain('Waiting for ClickUp')
    expect(button(card, 'Waiting for ClickUp').props.disabled).toBe(true)
    connectPending.resolve({ ok: true, tools: ['alpha'] })
    await card.settle()
    expect(card.text()).not.toContain('stale-tool')
    expect(card.text()).not.toContain('Waiting for ClickUp')
  })

  it('a late ClickUp test does not clear a disconnect error', async () => {
    const pending = deferred<{ ok: boolean; tools: string[] }>()
    mcpTestConnection.mockReturnValue(pending.promise)
    mcpDisconnect.mockRejectedValue(new Error('fixture-token'))
    const { card } = clickup(vi.fn(), [
      {
        id: 'clickup',
        kind: 'clickup',
        label: 'ClickUp',
        endpointUrl: 'https://mcp.clickup.com/mcp',
        connected: true,
        tools: [],
        extraHeaders: {}
      }
    ])
    await openAdvanced(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    button(card, 'Disconnect').props.onClick()
    await card.settle()
    pending.resolve({ ok: true, tools: ['stale-tool'] })
    await card.settle()
    expect(card.text()).not.toContain('stale-tool')
    expect(card.text()).not.toContain('fixture-token')
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not disconnect. Try again.')
  })

  it('a rejected ClickUp save renders the error and leaves the card idle', async () => {
    mcpTestConnection.mockResolvedValue({ ok: true, tools: ['alpha'] })
    mcpSaveConnection.mockRejectedValue(new Error('fixture-token'))
    const { card } = clickup()
    await openAdvanced(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    button(card, 'Save').props.onClick()
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe(
      'Could not save the connection. Try again.'
    )
    expect(card.text()).not.toContain('fixture-token')
    expect(spinning(card)).toBe(false)
    expect(button(card, 'Test connection').props.disabled).toBe(false)
  })

  it('a rejected Operator status does not reject the Plane card', async () => {
    const reasons: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      reasons.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    operatorStatus.mockRejectedValue(new Error('fixture-token'))
    const shell = track(mountComponent(PlaneCard, { settings: settings(), patch: vi.fn() }))
    await shell.settle()
    await new Promise<void>((resolve) => setImmediate(resolve))
    process.off('unhandledRejection', onUnhandled)
    expect(reasons).toEqual([])
    expect(shell.text()).not.toContain('fixture-token')
    const card = shell.one((e) => e.props.kind === 'plane', 'plane')
    expect(card.props.operatorManaged).toBeUndefined()
  })

  it('a ClickUp test does not start while connect is still running', async () => {
    const pending = deferred<{ ok: boolean; tools: string[] }>()
    mcpClickupConnect.mockReturnValue(pending.promise)
    const { card } = clickup()
    await openAdvanced(card)
    button(card, 'Connect').props.onClick()
    await card.settle()
    expect(button(card, 'Test connection').props.disabled).toBe(true)
    button(card, 'Test connection').props.onClick()
    expect(mcpTestConnection).not.toHaveBeenCalled()
    pending.resolve({ ok: false, error: 'Could not connect ClickUp.' })
    await card.settle()
    expect(mcpTestConnection).not.toHaveBeenCalled()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not connect ClickUp.')
    expect(cardRoot(card).props['aria-busy']).toBe(false)
  })

  it('a second ClickUp connect does not start while the first is still running', async () => {
    const pending = deferred<{ ok: boolean; tools: string[] }>()
    mcpClickupConnect.mockReturnValue(pending.promise)
    const patch = vi.fn()
    const { card } = clickup(patch)
    button(card, 'Connect').props.onClick()
    button(card, 'Connect').props.onClick()
    expect(mcpClickupConnect).toHaveBeenCalledTimes(1)
    pending.resolve({ ok: true, tools: ['alpha'] })
    await card.settle()
    expect(mcpClickupConnect).toHaveBeenCalledTimes(1)
    expect(patch).toHaveBeenCalledTimes(1)
    expect(cardRoot(card).props['aria-busy']).toBe(false)
    expect(spinning(card)).toBe(false)
    expect(card.text()).not.toContain('Waiting for ClickUp')
  })

  it('a ClickUp reconnect that is still running ignores Disconnect', async () => {
    const pending = deferred<{ ok: boolean; tools: string[] }>()
    mcpClickupConnect.mockReturnValue(pending.promise)
    const patch = vi.fn()
    const { card } = clickup(patch, [clickupLink])
    button(card, 'Reconnect').props.onClick()
    await card.settle()
    expect(cardRoot(card).props['aria-busy']).toBe(true)
    expect(button(card, 'Disconnect').props.disabled).toBe(true)
    button(card, 'Disconnect').props.onClick()
    expect(mcpDisconnect).not.toHaveBeenCalled()
    pending.resolve({ ok: true, tools: ['alpha'] })
    await card.settle()
    expect(mcpDisconnect).not.toHaveBeenCalled()
    expect(patch).toHaveBeenCalledTimes(1)
    const saved = patch.mock.calls[0]?.[0] as { mcpConnections: Array<{ connected: boolean }> }
    expect(saved.mcpConnections[0]?.connected).toBe(true)
    expect(cardRoot(card).props['aria-busy']).toBe(false)
  })

  it('a ClickUp save that is still running ignores Disconnect', async () => {
    const pending = deferred<{ ok: boolean; tools: string[] }>()
    mcpTestConnection.mockResolvedValue({ ok: true, tools: ['alpha'] })
    mcpSaveConnection.mockReturnValue(pending.promise)
    const patch = vi.fn()
    const { card } = clickup(patch, [clickupLink])
    await openAdvanced(card)
    button(card, 'Test connection').props.onClick()
    await card.settle()
    button(card, 'Save').props.onClick()
    await card.settle()
    expect(button(card, 'Disconnect').props.disabled).toBe(true)
    button(card, 'Disconnect').props.onClick()
    expect(mcpDisconnect).not.toHaveBeenCalled()
    pending.resolve({ ok: true, tools: ['alpha'] })
    await card.settle()
    expect(mcpDisconnect).not.toHaveBeenCalled()
    expect(patch).toHaveBeenCalledTimes(1)
    expect(button(card, 'Disconnect').props.disabled).toBe(false)
  })

  it('a ClickUp disconnect that is still running ignores Reconnect', async () => {
    const pending = deferred<{ ok: boolean }>()
    mcpDisconnect.mockReturnValue(pending.promise)
    const patch = vi.fn()
    const { card } = clickup(patch, [clickupLink])
    button(card, 'Disconnect').props.onClick()
    await card.settle()
    expect(button(card, 'Reconnect').props.disabled).toBe(true)
    button(card, 'Reconnect').props.onClick()
    expect(mcpClickupConnect).not.toHaveBeenCalled()
    pending.resolve({ ok: true })
    await card.settle()
    expect(mcpClickupConnect).not.toHaveBeenCalled()
    const saved = patch.mock.calls[0]?.[0] as { mcpConnections: Array<{ connected: boolean }> }
    expect(saved.mcpConnections[0]?.connected).toBe(false)
    expect(cardRoot(card).props['aria-busy']).toBe(false)
  })

  it('a second ClickUp disconnect does not start while the first is still running', async () => {
    const pending = deferred<{ ok: boolean }>()
    mcpDisconnect.mockReturnValue(pending.promise)
    const { card } = clickup(vi.fn(), [clickupLink])
    button(card, 'Disconnect').props.onClick()
    button(card, 'Disconnect').props.onClick()
    expect(mcpDisconnect).toHaveBeenCalledTimes(1)
    pending.resolve({ ok: true })
    await card.settle()
    expect(mcpDisconnect).toHaveBeenCalledTimes(1)
  })

  it('keeps Disconnect disabled when the key changes during a disconnect', async () => {
    const pending = deferred<{ ok: boolean }>()
    mcpDisconnect.mockReturnValue(pending.promise)
    const { card } = clickup(vi.fn(), [clickupLink])
    await openAdvanced(card)
    button(card, 'Disconnect').props.onClick()
    await card.settle()
    card.one((e) => e.type === 'input' && e.props.type === 'password', 'key').props.onChange({
      target: { value: 'replacement-key' }
    })
    await card.settle()
    expect(button(card, 'Disconnect').props.disabled).toBe(true)
    expect(mcpClickupConnect).not.toHaveBeenCalled()
    pending.resolve({ ok: true })
    await card.settle()
    expect(mcpClickupConnect).not.toHaveBeenCalled()
    expect(button(card, 'Disconnect').props.disabled).toBe(false)
  })
})
