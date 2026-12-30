import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LocalMcpStatus, LocalToolsApi, MeetingWebhookConfig, PhoneCompanionStatus } from '@shared/local-tools'
import { mountComponent, textOf, type El, type Mounted } from '../../test-helpers/hook-runtime'
import { Section } from '../../ui/Section'
import { Toggle } from '../../ui/Toggle'
import { LocalToolsSection } from './LocalToolsSection'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const mounted: Array<{ unmount(): void }> = []
function track<T extends { unmount(): void }>(v: T): T {
  mounted.push(v)
  return v
}

function makeMcpStatus(enabled: boolean, claudeInstalled = false): LocalMcpStatus {
  return {
    enabled,
    port: enabled ? 19224 : 0,
    url: enabled ? 'http://127.0.0.1:19224/mcp' : '',
    tokenPreview: enabled ? 'abcd...1234' : '',
    clients: [
      {
        id: 'claude-code',
        label: 'Claude Code',
        detected: true,
        installed: claudeInstalled,
        configPath: '/Users/test/.claude.json'
      },
      {
        id: 'cursor',
        label: 'Cursor',
        detected: true,
        installed: false,
        configPath: '/Users/test/.cursor/mcp.json'
      }
    ]
  }
}

function makePhoneStatus(enabled: boolean, pin = '482910'): PhoneCompanionStatus {
  return {
    enabled,
    url: enabled ? 'http://192.168.1.42:54321/' : '',
    pairingPin: enabled ? pin : '',
    qrSvg: enabled
      ? '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 29 29"><rect width="29" height="29"/></svg>'
      : '',
    connectedClients: enabled ? 1 : 0,
    recentCaptures: []
  }
}

function createApi(): LocalToolsApi {
  let mcpState = makeMcpStatus(true, false)
  let webhooks: MeetingWebhookConfig[] = [
    {
      id: 'wh_1',
      name: 'CRM Sync',
      url: 'https://hooks.example.com/crm',
      secretRef: 'sec_1',
      events: ['meeting.recap_ready'],
      enabled: true
    }
  ]
  let phoneState = makePhoneStatus(false)

  return {
    mcpStatus: vi.fn(async () => ({ ok: true as const, status: mcpState })),
    mcpSetEnabled: vi.fn(async (enabled: boolean) => {
      mcpState = makeMcpStatus(enabled, false)
      return { ok: true as const, status: mcpState }
    }),
    mcpInstallClient: vi.fn(async () => {
      mcpState = makeMcpStatus(true, true)
      return { ok: true as const, status: mcpState }
    }),
    mcpUninstallClient: vi.fn(async () => {
      mcpState = makeMcpStatus(true, false)
      return { ok: true as const, status: mcpState }
    }),
    webhooksList: vi.fn(async () => ({ ok: true as const, webhooks })),
    webhooksSave: vi.fn(async (input) => {
      const created: MeetingWebhookConfig = {
        id: 'wh_2',
        name: input.name,
        url: input.url,
        secretRef: 'sec_2',
        events: input.events,
        enabled: input.enabled
      }
      webhooks = [...webhooks, created]
      return { ok: true as const, webhook: created }
    }),
    webhooksRemove: vi.fn(async (id: string) => {
      webhooks = webhooks.filter((w) => w.id !== id)
      return { ok: true as const }
    }),
    webhooksTest: vi.fn(async () => ({
      ok: true as const,
      result: { ok: true, httpStatus: 200, latencyMs: 35 }
    })),
    webhooksDeliveries: vi.fn(async () => ({ ok: true as const, deliveries: [] })),
    voiceRoutesList: vi.fn(async () => ({ ok: true as const, routes: [] })),
    voiceRoutesSave: vi.fn(async (input) => ({
      ok: true as const,
      route: { id: 'vr_1', ...input }
    })),
    voiceRoutesRemove: vi.fn(async () => ({ ok: true as const })),
    phoneStatus: vi.fn(async () => ({ ok: true as const, status: phoneState })),
    phoneSetEnabled: vi.fn(async (enabled: boolean) => {
      phoneState = makePhoneStatus(enabled)
      return { ok: true as const, status: phoneState }
    }),
    phoneRotatePin: vi.fn(async () => {
      phoneState = makePhoneStatus(true, '991122')
      return { ok: true as const, status: phoneState }
    })
  }
}

function buttonByText(card: Mounted<{ api?: LocalToolsApi }>, label: string): El {
  return card.one((e) => e.type === 'button' && textOf(e).includes(label), label)
}

afterEach(() => {
  vi.useRealTimers()
  for (const item of mounted) item.unmount()
  mounted.length = 0
})

describe('LocalToolsSection', () => {
  it('renders both cards and installs an MCP client with 1 click', async () => {
    const api = createApi()
    const card = track(mountComponent(LocalToolsSection, { api }))
    await card.settle()

    const mcpSection = card.one(
      (e) => e.type === Section && e.props.title === 'Local AI Tools (MCP Server)',
      'mcp card'
    )
    expect(mcpSection.props.chip).toBe('127.0.0.1:19224')
    const phoneSection = card.one(
      (e) => e.type === Section && e.props.title === 'Phone Companion (Wi-Fi QR)',
      'phone card'
    )
    expect(phoneSection.props.chip).toBe('Off')

    buttonByText(card, 'Claude Code').props.onClick()
    await card.settle()
    expect(api.mcpInstallClient).toHaveBeenCalledWith('claude-code')
    expect(card.text()).toContain('Installed')
  })

  it('names the file and the reason when a program cannot be set up', async () => {
    const api = createApi()
    const status = makeMcpStatus(true, false)
    status.clients[0] = { ...status.clients[0]!, detail: 'Métis cannot read it as JSON, so it was left as it is.' }
    api.mcpStatus = vi.fn(async () => ({ ok: true as const, status }))
    api.mcpInstallClient = vi.fn(async () => ({ ok: false as const, error: 'call_failed' as const }))
    const card = track(mountComponent(LocalToolsSection, { api }))
    await card.settle()

    buttonByText(card, 'Claude Code').props.onClick()
    await card.settle()
    expect(card.text()).toContain(
      'Could not change /Users/test/.claude.json. Métis cannot read it as JSON, so it was left as it is.'
    )
  })

  it('says a program with an old key must be installed again, and a press installs it', async () => {
    const api = createApi()
    const status = makeMcpStatus(true, true)
    status.clients[0] = { ...status.clients[0]!, outdated: true }
    api.mcpStatus = vi.fn(async () => ({ ok: true as const, status }))
    const card = track(mountComponent(LocalToolsSection, { api }))
    await card.settle()

    expect(textOf(buttonByText(card, 'Claude Code'))).toContain('Install again')
    buttonByText(card, 'Claude Code').props.onClick()
    await card.settle()
    expect(api.mcpInstallClient).toHaveBeenCalledWith('claude-code')
    expect(api.mcpUninstallClient).not.toHaveBeenCalled()
  })

  it('toggles Phone Companion to reveal QR SVG and 6-digit PIN', async () => {
    const api = createApi()
    const card = track(mountComponent(LocalToolsSection, { api }))
    await card.settle()

    const phoneToggle = card.one((e) => e.type === Toggle && e.props.label === 'Enable Phone Companion', 'phone toggle')
    ;(phoneToggle.props.onChange as (v: boolean) => void)(true)
    await card.settle()

    expect(api.phoneSetEnabled).toHaveBeenCalledWith(true)
    expect(card.text()).toContain('482910')
    expect(card.text()).toContain('http://192.168.1.42:54321/')
    const qrImg = card.one((e) => e.type === 'img' && e.props.alt === 'Phone Companion QR Code', 'qr img')
    expect(String(qrImg.props.src)).toContain('data:image/svg+xml')

    buttonByText(card, 'Rotate PIN').props.onClick()
    await card.settle()
    expect(card.text()).toContain('991122')
  })

  it('offers no webhook or voice route: nothing in the app ever fires one', async () => {
    const card = track(mountComponent(LocalToolsSection, { api: createApi() }))
    await card.settle()
    expect(() =>
      card.one((e) => typeof e.type === 'function' && e.type.name === 'LocalToolsWebhooksCard', 'webhooks card')
    ).toThrow()
  })

  it('counts a phone that pairs while the page is open', async () => {
    vi.useFakeTimers()
    const api = createApi()
    let paired = 0
    const on = (): PhoneCompanionStatus => ({ ...makePhoneStatus(true), connectedClients: paired })
    api.phoneStatus = vi.fn(async () => ({ ok: true as const, status: on() }))
    const card = track(mountComponent(LocalToolsSection, { api }))
    const chip = () =>
      card.one((e) => e.type === Section && e.props.title === 'Phone Companion (Wi-Fi QR)', 'phone').props.chip
    await vi.advanceTimersByTimeAsync(0)
    expect(chip()).toBe('0 paired')
    paired = 1
    await vi.advanceTimersByTimeAsync(3000)
    expect(chip()).toBe('1 paired')
  })
})
