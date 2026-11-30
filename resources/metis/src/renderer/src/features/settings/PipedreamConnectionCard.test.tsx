import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { PIPEDREAM_CONNECT_URL, PIPEDREAM_MCP_ENDPOINT } from '@shared/pipedream-apps'
import { mountComponent, textOf } from '../../test-helpers/hook-runtime'
import { PipedreamConnectionCard } from './PipedreamConnectionCard'
import { searchSettingsTabs } from './settings-tabs'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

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
          endpointUrl: PIPEDREAM_MCP_ENDPOINT,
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
  mcpTestConnection.mockReset()
  mcpSaveConnection.mockReset()
  mcpDisconnect.mockReset()
  vi.stubGlobal('window', {
    toto: {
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

describe('PipedreamConnectionCard', () => {
  it('renders 14 curated app pills, toggles selection, filters by query, and validates custom slugs', async () => {
    const card = mountComponent(PipedreamConnectionCard, { settings: makeSettings(), patch: vi.fn() })
    mounted.push(card)

    const pills = card.all().filter((el) => el.type === 'button' && typeof el.props['data-pipedream-app'] === 'string')
    expect(pills).toHaveLength(14)

    const slack = card.one((el) => el.type === 'button' && el.props['data-pipedream-app'] === 'slack', 'slack pill')
    expect(slack.props['aria-pressed']).toBe(false)
    slack.props.onClick()
    await card.settle()

    const slackSelected = card.one(
      (el) => el.type === 'button' && el.props['data-pipedream-app'] === 'slack',
      'selected slack pill'
    )
    expect(slackSelected.props['aria-pressed']).toBe(true)

    const filterInput = card.one(
      (el) => el.type === 'input' && el.props['data-pipedream-filter'] === 'true',
      'app filter input'
    )
    filterInput.props.onChange({ target: { value: 'crm' } })
    await card.settle()
    const filtered = card
      .all()
      .filter((el) => el.type === 'button' && typeof el.props['data-pipedream-app'] === 'string')
    expect(filtered.map((el) => el.props['data-pipedream-app'])).toEqual(['hubspot', 'salesforce'])

    card
      .one((el) => el.type === 'input' && el.props['data-pipedream-custom-slug'] === 'true', 'custom slug input')
      .props.onChange({ target: { value: '../bad' } })
    await card.settle()
    card.one((el) => el.type === 'button' && textOf(el) === 'Add', 'Add custom slug button').props.onClick()
    await card.settle()
    expect(card.text()).toContain('lowercase letters')

    card
      .one((el) => el.type === 'input' && el.props['data-pipedream-custom-slug'] === 'true', 'custom slug input')
      .props.onChange({ target: { value: 'Zendesk' } })
    await card.settle()
    card.one((el) => el.type === 'button' && textOf(el) === 'Add', 'Add custom slug button').props.onClick()
    await card.settle()
    expect(card.text()).toContain('Zendesk')
  })

  it('tests and connects with selected apps, clears API key, opens Pipedream auth, and disconnects cleanly', async () => {
    const patch = vi.fn()
    mcpTestConnection.mockResolvedValue({
      ok: true,
      tools: ['slack-send-message', 'notion-create-page', 'github-create-issue']
    })
    mcpSaveConnection.mockResolvedValue({
      ok: true,
      tools: ['slack-send-message', 'notion-create-page', 'github-create-issue']
    })
    mcpDisconnect.mockResolvedValue({ ok: true })

    const card = mountComponent(PipedreamConnectionCard, { settings: makeSettings(), patch })
    mounted.push(card)

    card.one((el) => el.type === 'button' && el.props['data-pipedream-app'] === 'slack', 'slack').props.onClick()
    await card.settle()
    card.one((el) => el.type === 'button' && el.props['data-pipedream-app'] === 'notion', 'notion').props.onClick()
    await card.settle()

    card
      .one((el) => el.type === 'input' && el.props.type === 'password', 'api key input')
      .props.onChange({ target: { value: 'pd_secret_token_999' } })
    await card.settle()

    card.one((el) => el.type === 'button' && textOf(el) === 'Test', 'Test button').props.onClick()
    await card.settle()
    expect(mcpTestConnection).toHaveBeenCalledWith({
      connectionId: 'pipedream',
      endpointUrl: PIPEDREAM_MCP_ENDPOINT,
      apiKey: 'pd_secret_token_999',
      extraHeaders: { 'x-pd-app-slug': 'slack,notion' }
    })
    expect(card.text()).toContain('3 tools')
    expect(card.text()).toContain('Slack · slack-send-message')

    card.one((el) => el.type === 'button' && textOf(el) === 'Connect', 'Connect button').props.onClick()
    await card.settle()
    expect(mcpSaveConnection).toHaveBeenCalledWith({
      connectionId: 'pipedream',
      endpointUrl: PIPEDREAM_MCP_ENDPOINT,
      apiKey: 'pd_secret_token_999',
      extraHeaders: { 'x-pd-app-slug': 'slack,notion' },
      label: 'Pipedream',
      pipedreamApps: ['slack', 'notion']
    })
    expect(patch).toHaveBeenCalledTimes(1)
    const afterKey = card.one((el) => el.type === 'input' && el.props.type === 'password', 'cleared key input')
    expect(afterKey.props.value).toBe('')

    const authLink = card.one(
      (el) => el.type === 'a' && textOf(el).includes('Authorize apps in Pipedream'),
      'authorize link'
    )
    expect(authLink.props.href).toBe(PIPEDREAM_CONNECT_URL)
    expect(authLink.props.target).toBe('_blank')
    expect(authLink.props.rel).toBe('noopener noreferrer')

    const connectedCard = mountComponent(PipedreamConnectionCard, {
      settings: makeSettings({
        connected: true,
        tools: ['slack-send-message', 'notion-create-page'],
        pipedreamApps: ['slack', 'notion']
      }),
      patch
    })
    mounted.push(connectedCard)
    expect(connectedCard.text()).toContain('Connected')
    expect(connectedCard.text()).toContain('2 apps selected')
    expect(connectedCard.text()).toContain('2 tools ready')
    connectedCard.one((el) => el.type === 'button' && textOf(el) === 'Disconnect', 'Disconnect').props.onClick()
    await connectedCard.settle()
    expect(mcpDisconnect).toHaveBeenCalledWith({ connectionId: 'pipedream' })
  })

  it('never leaks the pasted bearer token in an error banner', async () => {
    const token = 'pd_top_secret_leak_check'
    mcpTestConnection.mockResolvedValue({ ok: false, error: `Auth failed for ${token}` })
    const card = mountComponent(PipedreamConnectionCard, { settings: makeSettings(), patch: vi.fn() })
    mounted.push(card)
    card
      .one((el) => el.type === 'input' && el.props.type === 'password', 'api key input')
      .props.onChange({ target: { value: token } })
    await card.settle()
    card.one((el) => el.type === 'button' && textOf(el) === 'Test', 'Test button').props.onClick()
    await card.settle()
    expect(card.text()).toContain('Auth failed for [redacted]')
    expect(card.text()).not.toContain(token)
  })

  it('surfaces Brain tab when searching Settings for pipedream, slack, or notion', () => {
    expect(searchSettingsTabs('pipedream').map((t) => t.id)).toContain('intelligence')
    expect(searchSettingsTabs('slack').map((t) => t.id)).toContain('intelligence')
    expect(searchSettingsTabs('notion').map((t) => t.id)).toContain('intelligence')
  })
})
