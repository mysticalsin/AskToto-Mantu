import type { IpcMainInvokeEvent } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_TOOLS_IPC,
  type LocalMcpStatus,
  type MeetingWebhookConfig,
  type PhoneCompanionStatus,
  type VoiceCommandRoute
} from '@shared/local-tools'
import { registerLocalToolsIpc } from './local-tools-ipc'
import { SenderRefusal, type AuthorizeSender } from './sender-auth'

type Handler = (event: IpcMainInvokeEvent, raw?: unknown) => Promise<unknown>

const sampleMcpStatus: LocalMcpStatus = {
  enabled: true,
  port: 19224,
  url: 'http://127.0.0.1:19224/mcp',
  tokenPreview: 'abcd...1234',
  clients: []
}

const sampleWebhook: MeetingWebhookConfig = {
  id: 'wh_1',
  name: 'CRM',
  url: 'https://hooks.example.com/crm',
  secretRef: 'sec_1',
  events: ['meeting.recap_ready'],
  enabled: true
}

const sampleRoute: VoiceCommandRoute = {
  id: 'vr_1',
  triggerPhrase: 'ask claude code',
  targetKind: 'cli',
  target: 'claude',
  enabled: true
}

const samplePhoneStatus: PhoneCompanionStatus = {
  enabled: true,
  url: 'http://192.168.1.10:50000/',
  pairingPin: '123456',
  qrSvg: '<svg></svg>',
  connectedClients: 0,
  recentCaptures: []
}

function setup(options: { authorized?: boolean; signedIn?: boolean } = {}) {
  const handlers = new Map<string, Handler>()
  const authorizeSender = vi.fn((_e, opts) => {
    if (options.authorized === false) throw new SenderRefusal('wrong-window', opts.surface)
    return { ownerKey: 'owner-1', sessionId: 'sess-1', contextRevision: 1 }
  }) as unknown as AuthorizeSender

  const localMcp = {
    getStatus: vi.fn(async () => sampleMcpStatus),
    setEnabled: vi.fn(async () => sampleMcpStatus),
    installClient: vi.fn(async () => ({ status: sampleMcpStatus, backupPath: '/tmp/b.bak' })),
    uninstallClient: vi.fn(async () => ({ status: sampleMcpStatus }))
  }
  const webhooks = {
    list: vi.fn(async () => [sampleWebhook]),
    save: vi.fn(async () => sampleWebhook),
    remove: vi.fn(async (id: string) => id === 'wh_1'),
    test: vi.fn(async (id: string) => (id === 'wh_1' ? { ok: true, httpStatus: 200, latencyMs: 12 } : null)),
    listDeliveries: vi.fn(async () => [])
  }
  const voiceRoutes = {
    list: vi.fn(async () => [sampleRoute]),
    save: vi.fn(async () => sampleRoute),
    remove: vi.fn(async (id: string) => id === 'vr_1')
  }
  const phoneCompanion = {
    getStatus: vi.fn(() => samplePhoneStatus),
    setEnabled: vi.fn(async () => samplePhoneStatus),
    rotatePin: vi.fn(() => ({ ...samplePhoneStatus, pairingPin: '654321' }))
  }

  registerLocalToolsIpc({
    ipcMain: { handle: (ch, fn) => void handlers.set(ch, fn as Handler) },
    authorizeSender,
    requireAuth: () => options.signedIn !== false,
    localMcp,
    webhooks,
    voiceRoutes,
    phoneCompanion
  })

  const call = (channel: string, raw?: unknown) =>
    (handlers.get(channel) as Handler)({ sender: { id: 1 } } as unknown as IpcMainInvokeEvent, raw)

  return { handlers, call, localMcp, webhooks, voiceRoutes, phoneCompanion, authorizeSender }
}

describe('registerLocalToolsIpc', () => {
  it('registers all local-tools IPC channels', () => {
    const { handlers } = setup()
    expect([...handlers.keys()].sort()).toEqual(Object.values(LOCAL_TOOLS_IPC).sort())
  })

  it('refuses unauthorized senders before touching any service', async () => {
    const { call, localMcp, phoneCompanion } = setup({ authorized: false })
    await expect(call(LOCAL_TOOLS_IPC.mcpStatus)).rejects.toBeInstanceOf(SenderRefusal)
    await expect(call(LOCAL_TOOLS_IPC.phoneRotatePin)).rejects.toBeInstanceOf(SenderRefusal)
    expect(localMcp.getStatus).not.toHaveBeenCalled()
    expect(phoneCompanion.rotatePin).not.toHaveBeenCalled()
  })

  it('returns auth_required when signed out', async () => {
    const { call, webhooks } = setup({ signedIn: false })
    expect(await call(LOCAL_TOOLS_IPC.webhooksList)).toEqual({ ok: false, error: 'auth_required' })
    expect(webhooks.list).not.toHaveBeenCalled()
  })

  it('validates strict schemas and rejects unexpected fields', async () => {
    const { call, localMcp, webhooks } = setup()
    expect(await call(LOCAL_TOOLS_IPC.mcpStatus, { extra: true })).toEqual({ ok: false, error: 'invalid_input' })
    expect(await call(LOCAL_TOOLS_IPC.mcpInstallClient, { clientId: 'unknown-client' })).toEqual({
      ok: false,
      error: 'invalid_input'
    })
    expect(
      await call(LOCAL_TOOLS_IPC.webhooksSave, { name: '', url: 'https://a.test', events: [], enabled: true })
    ).toEqual({
      ok: false,
      error: 'invalid_input'
    })
    expect(localMcp.installClient).not.toHaveBeenCalled()
    expect(webhooks.save).not.toHaveBeenCalled()
  })

  it('routes valid calls across MCP, webhooks, voice routes, and phone companion', async () => {
    const { call } = setup()

    expect(await call(LOCAL_TOOLS_IPC.mcpInstallClient, { clientId: 'claude-code' })).toEqual({
      ok: true,
      status: sampleMcpStatus,
      backupPath: '/tmp/b.bak'
    })
    expect(await call(LOCAL_TOOLS_IPC.webhooksTest, { id: 'wh_1' })).toEqual({
      ok: true,
      result: { ok: true, httpStatus: 200, latencyMs: 12 }
    })
    expect(await call(LOCAL_TOOLS_IPC.webhooksTest, { id: 'missing' })).toEqual({
      ok: false,
      error: 'not_found'
    })
    expect(
      await call(LOCAL_TOOLS_IPC.voiceRoutesSave, {
        triggerPhrase: 'ask claude code',
        targetKind: 'cli',
        target: 'claude',
        enabled: true
      })
    ).toEqual({ ok: true, route: sampleRoute })
    expect(await call(LOCAL_TOOLS_IPC.phoneRotatePin)).toEqual({
      ok: true,
      status: { ...samplePhoneStatus, pairingPin: '654321' }
    })
  })
})
