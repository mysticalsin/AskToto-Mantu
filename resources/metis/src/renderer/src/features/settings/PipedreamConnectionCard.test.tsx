import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { PIPEDREAM_MCP_ENDPOINT, PIPEDREAM_OAUTH_MCP_ENDPOINT } from '@shared/pipedream-apps'
import { mountComponent, textOf } from '../../test-helpers/hook-runtime'
import { PipedreamConnectionCard } from './PipedreamConnectionCard'
import { searchSettingsTabs } from './settings-tabs'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const pipedreamConnectApp = vi.fn()
const pipedreamOpenAccount = vi.fn()
const pipedreamDisconnectApp = vi.fn()
const pipedreamCancelConnect = vi.fn()
const mcpTestConnection = vi.fn()
const mcpSaveConnection = vi.fn()
const mcpDisconnect = vi.fn()
const mounted: Array<{ unmount(): void }> = []

function makeSettings(overrides?: Partial<PublicSettings['mcpConnections'][number]>): PublicSettings {
  const mcpConnections = overrides
    ? [
        {
          id: 'pipedream' as const,
          kind: 'pipedream' as const,
          label: 'Pipedream',
          endpointUrl: PIPEDREAM_OAUTH_MCP_ENDPOINT,
          connected: false,
          tools: [],
          extraHeaders: {},
          pipedreamApps: [],
          ...overrides
        }
      ]
    : []
  return { mcpConnections } as unknown as PublicSettings
}

beforeEach(() => {
  pipedreamConnectApp.mockReset()
  pipedreamOpenAccount.mockReset()
  pipedreamDisconnectApp.mockReset()
  pipedreamCancelConnect.mockReset()
  mcpTestConnection.mockReset()
  mcpSaveConnection.mockReset()
  mcpDisconnect.mockReset()
  vi.stubGlobal('window', {
    toto: {
      pipedreamConnectApp,
      pipedreamOpenAccount,
      pipedreamDisconnectApp,
      pipedreamCancelConnect,
      mcpTestConnection,
      mcpSaveConnection,
      mcpDisconnect
    }
  })
})

afterEach(() => {
  for (const entry of mounted) entry.unmount()
  mounted.length = 0
  vi.unstubAllGlobals()
})

describe('PipedreamConnectionCard (1-click plug-and-play)', () => {
  it('renders 14 curated tiles, connects an app in 1 click, shows Connecting state, and updates to Connected', async () => {
    let resolveConnect!: (value: unknown) => void
    pipedreamConnectApp.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveConnect = resolve
        })
    )
    const patch = vi.fn()
    const card = mountComponent(PipedreamConnectionCard, { settings: makeSettings(), patch })
    mounted.push(card)

    expect(card.text()).toContain('Click any app to sign in and connect your account. Nothing sends itself.')
    const tiles = card.all().filter((el) => el.type === 'button' && typeof el.props['data-pipedream-app'] === 'string')
    expect(tiles).toHaveLength(14)

    const advanced = card.one(
      (el) => el.type === 'details' && el.props['data-pipedream-advanced'] === 'true',
      'advanced details disclosure'
    )
    expect(advanced.props.open).toBeUndefined()

    const slack = card.one((el) => el.type === 'button' && el.props['data-pipedream-app'] === 'slack', 'slack tile')
    slack.props.onClick()
    await card.settle()

    expect(pipedreamConnectApp).toHaveBeenCalledWith({ appSlug: 'slack' })
    expect(card.text()).toContain('Connecting...')
    expect(card.text()).toContain('Cancel')

    resolveConnect({
      ok: true,
      connection: {
        id: 'pipedream',
        kind: 'pipedream',
        label: 'Pipedream',
        endpointUrl: PIPEDREAM_OAUTH_MCP_ENDPOINT,
        connected: true,
        tools: ['slack-send-message'],
        extraHeaders: { 'x-pd-app-slug': 'slack' },
        pipedreamApps: ['slack'],
        lastSyncAt: 1_700_000_000_000
      },
      tools: ['slack-send-message']
    })
    await card.settle()

    expect(patch).toHaveBeenCalledTimes(1)
    expect(card.text()).toContain('Connected')
    expect(card.text()).toContain('1 app connected')
    expect(card.text()).toContain('1 tool ready')
    expect(
      card.one(
        (el) => el.props['data-pipedream-app'] === 'slack' && el.props['data-pipedream-state'] === 'connected',
        'connected slack tile'
      )
    ).toBeTruthy()
  })

  it('cancels an in-flight connection cleanly via Cancel button', async () => {
    pipedreamConnectApp.mockImplementation(() => new Promise(() => undefined))
    pipedreamCancelConnect.mockResolvedValue({ ok: true })
    const card = mountComponent(PipedreamConnectionCard, { settings: makeSettings(), patch: vi.fn() })
    mounted.push(card)

    card.one((el) => el.type === 'button' && el.props['data-pipedream-app'] === 'notion', 'notion tile').props.onClick()
    await card.settle()
    expect(card.text()).toContain('Connecting...')

    card.one((el) => el.type === 'button' && textOf(el) === 'Cancel', 'Cancel button').props.onClick()
    await card.settle()
    expect(pipedreamCancelConnect).toHaveBeenCalledTimes(1)
    expect(card.text()).not.toContain('Connecting...')
  })

  it('filters apps and surfaces a 1-click Connect tile for any custom app in Pipedream catalog', async () => {
    pipedreamConnectApp.mockResolvedValue({
      ok: true,
      connection: {
        id: 'pipedream',
        kind: 'pipedream',
        label: 'Pipedream',
        endpointUrl: PIPEDREAM_OAUTH_MCP_ENDPOINT,
        connected: true,
        tools: ['gmail-send-email'],
        extraHeaders: { 'x-pd-app-slug': 'gmail' },
        pipedreamApps: ['gmail'],
        lastSyncAt: 1_700_000_000_000
      }
    })
    const patch = vi.fn()
    const card = mountComponent(PipedreamConnectionCard, { settings: makeSettings(), patch })
    mounted.push(card)

    const filterInput = card.one(
      (el) => el.type === 'input' && el.props['data-pipedream-filter'] === 'true',
      'app search input'
    )
    filterInput.props.onChange({ target: { value: 'crm' } })
    await card.settle()
    const crmSlugs = card
      .all()
      .filter(
        (el) =>
          el.type === 'button' &&
          typeof el.props['data-pipedream-app'] === 'string' &&
          !el.props['data-pipedream-custom-connect']
      )
      .map((el) => el.props['data-pipedream-app'])
    expect(crmSlugs).toEqual(['hubspot', 'salesforce'])

    filterInput.props.onChange({ target: { value: 'gmail' } })
    await card.settle()
    const customTile = card.one(
      (el) => el.type === 'button' && el.props['data-pipedream-custom-connect'] === 'true',
      'custom Gmail connect tile'
    )
    expect(textOf(customTile)).toContain('Connect "Gmail"')
    customTile.props.onClick()
    await card.settle()

    expect(pipedreamConnectApp).toHaveBeenCalledWith({ appSlug: 'gmail' })
    expect(patch).toHaveBeenCalledTimes(1)
  })

  it('supports Manage, per-app Disconnect, and full Disconnect on connected apps', async () => {
    pipedreamOpenAccount.mockResolvedValue({ ok: true })
    pipedreamDisconnectApp.mockResolvedValue({
      ok: true,
      connection: {
        id: 'pipedream',
        kind: 'pipedream',
        label: 'Pipedream',
        endpointUrl: PIPEDREAM_OAUTH_MCP_ENDPOINT,
        connected: true,
        tools: ['notion-create-page'],
        extraHeaders: { 'x-pd-app-slug': 'notion' },
        pipedreamApps: ['notion'],
        lastSyncAt: 1_700_000_000_001
      }
    })
    mcpDisconnect.mockResolvedValue({ ok: true })
    const patch = vi.fn()

    const card = mountComponent(PipedreamConnectionCard, {
      settings: makeSettings({
        connected: true,
        tools: ['slack-send-message', 'notion-create-page'],
        pipedreamApps: ['slack', 'notion']
      }),
      patch
    })
    mounted.push(card)

    expect(card.text()).toContain('2 apps connected')
    expect(card.text()).toContain('2 tools ready')

    const manageBtns = card.all().filter((el) => el.type === 'button' && textOf(el) === 'Manage')
    expect(manageBtns).toHaveLength(2)
    manageBtns[0]!.props.onClick()
    await card.settle()
    expect(pipedreamOpenAccount).toHaveBeenCalledWith({ appSlug: 'slack' })

    card
      .one((el) => el.type === 'button' && el.props['aria-label'] === 'Disconnect Slack', 'Disconnect Slack button')
      .props.onClick()
    await card.settle()
    expect(pipedreamDisconnectApp).toHaveBeenCalledWith({ appSlug: 'slack' })
    expect(patch).toHaveBeenCalledTimes(1)

    card.one((el) => el.type === 'button' && textOf(el) === 'Disconnect', 'Disconnect all button').props.onClick()
    await card.settle()
    expect(mcpDisconnect).toHaveBeenCalledWith({ connectionId: 'pipedream' })
  })

  it('keeps manual token Test/Save inside Advanced disclosure, clears token, and redacts token on error', async () => {
    const patch = vi.fn()
    mcpTestConnection.mockResolvedValue({
      ok: true,
      tools: ['slack-send-message', 'github-create-issue']
    })
    mcpSaveConnection.mockResolvedValue({
      ok: true,
      tools: ['slack-send-message', 'github-create-issue']
    })

    const card = mountComponent(PipedreamConnectionCard, { settings: makeSettings(), patch })
    mounted.push(card)

    card
      .one((el) => el.type === 'input' && el.props.type === 'password', 'advanced api key input')
      .props.onChange({ target: { value: 'pd_secret_token_999' } })
    await card.settle()

    card.one((el) => el.type === 'button' && textOf(el) === 'Test', 'Test button').props.onClick()
    await card.settle()
    expect(mcpTestConnection).toHaveBeenCalledWith({
      connectionId: 'pipedream',
      endpointUrl: PIPEDREAM_MCP_ENDPOINT,
      apiKey: 'pd_secret_token_999',
      extraHeaders: {}
    })
    expect(card.text()).toContain('Found 2 tools')

    card.one((el) => el.type === 'button' && textOf(el) === 'Save', 'Save button').props.onClick()
    await card.settle()
    expect(mcpSaveConnection).toHaveBeenCalledWith({
      connectionId: 'pipedream',
      endpointUrl: PIPEDREAM_MCP_ENDPOINT,
      apiKey: 'pd_secret_token_999',
      extraHeaders: {},
      label: 'Pipedream',
      pipedreamApps: []
    })
    expect(patch).toHaveBeenCalledTimes(1)
    expect(card.one((el) => el.type === 'input' && el.props.type === 'password', 'cleared key').props.value).toBe('')

    const leakToken = 'pd_top_secret_leak_check'
    mcpTestConnection.mockResolvedValueOnce({ ok: false, error: `Auth failed for ${leakToken}` })
    card
      .one((el) => el.type === 'input' && el.props.type === 'password', 'leak check input')
      .props.onChange({ target: { value: leakToken } })
    await card.settle()
    card.one((el) => el.type === 'button' && textOf(el) === 'Test', 'Test button').props.onClick()
    await card.settle()
    expect(card.text()).toContain('Auth failed for [redacted]')
    expect(card.text()).not.toContain(leakToken)
  })

  it('surfaces Connections tab when searching Settings for pipedream, slack, or notion', () => {
    expect(searchSettingsTabs('pipedream').map((t) => t.id)).toContain('connections')
    expect(searchSettingsTabs('slack').map((t) => t.id)).toContain('connections')
    expect(searchSettingsTabs('notion').map((t) => t.id)).toContain('connections')
  })
})
