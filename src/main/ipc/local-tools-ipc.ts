import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import {
  LOCAL_TOOLS_IPC,
  LocalToolsClientPayloadSchema,
  LocalToolsIdPayloadSchema,
  LocalToolsSaveVoiceRoutePayloadSchema,
  LocalToolsSaveWebhookPayloadSchema,
  LocalToolsTogglePayloadSchema,
  type LocalMcpStatus,
  type McpClientId,
  type MeetingWebhookConfig,
  type PhoneCompanionStatus,
  type VoiceCommandRoute,
  type WebhookDeliveryRecord,
  type WebhookTestResult
} from '@shared/local-tools'
import { gateOverlaySender, SenderRefusal, type AuthorizeSender, type SenderEventLike } from './sender-auth'

export interface LocalToolsIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender?: AuthorizeSender
  assertMainWindow?: (event: SenderEventLike) => void
  requireAuth: () => boolean
  localMcp: {
    getStatus(): Promise<LocalMcpStatus>
    setEnabled(enabled: boolean, port?: number): Promise<LocalMcpStatus>
    installClient(clientId: McpClientId): Promise<{ status: LocalMcpStatus; backupPath?: string }>
    uninstallClient(clientId: McpClientId): Promise<{ status: LocalMcpStatus; backupPath?: string }>
  }
  webhooks: {
    list(): Promise<MeetingWebhookConfig[]>
    save(input: {
      id?: string
      name: string
      url: string
      secret?: string
      secretRef?: string
      events: MeetingWebhookConfig['events']
      enabled: boolean
    }): Promise<MeetingWebhookConfig>
    remove(id: string): Promise<boolean>
    test(id: string): Promise<WebhookTestResult | null>
    listDeliveries(): Promise<WebhookDeliveryRecord[]>
  }
  voiceRoutes: {
    list(): Promise<VoiceCommandRoute[]>
    save(input: {
      id?: string
      triggerPhrase: string
      targetKind: VoiceCommandRoute['targetKind']
      target: string
      enabled: boolean
    }): Promise<VoiceCommandRoute>
    remove(id: string): Promise<boolean>
  }
  phoneCompanion: {
    getStatus(): Promise<PhoneCompanionStatus> | PhoneCompanionStatus
    setEnabled(enabled: boolean, port?: number): Promise<PhoneCompanionStatus>
    rotatePin(): Promise<PhoneCompanionStatus> | PhoneCompanionStatus
  }
}

const AUTH_REQUIRED = { ok: false, error: 'auth_required' } as const
const INVALID_INPUT = { ok: false, error: 'invalid_input' } as const
const NOT_FOUND = { ok: false, error: 'not_found' } as const
const CALL_FAILED = { ok: false, error: 'call_failed' } as const

function isEmptyPayload(raw: unknown): boolean {
  return (
    raw === undefined ||
    raw === null ||
    (typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw as Record<string, unknown>).length === 0)
  )
}

export function registerLocalToolsIpc(deps: LocalToolsIpcDeps): void {
  const authorize = (event: IpcMainInvokeEvent, surface: string): void => {
    const senderEvent = event as unknown as SenderEventLike
    if (deps.authorizeSender) {
      deps.authorizeSender(senderEvent, {
        surface: `localTools.${surface}`,
        requireOwner: true,
        allowedFrames: 'main-window-top'
      })
      return
    }
    if (deps.assertMainWindow) {
      gateOverlaySender(senderEvent, {
        assertMainWindow: deps.assertMainWindow,
        surface: `localTools.${surface}`
      })
      return
    }
    throw new SenderRefusal('wrong-window', `localTools.${surface}`)
  }

  const handle = <T>(
    channel: string,
    surface: string,
    schema: { safeParse(raw: unknown): { success: true; data: T } | { success: false } } | null,
    run: (input: T) => Promise<unknown>
  ): void => {
    deps.ipcMain.handle(channel, async (event: IpcMainInvokeEvent, raw: unknown) => {
      authorize(event, surface)
      if (!deps.requireAuth()) return AUTH_REQUIRED

      let parsedInput = undefined as T
      if (schema) {
        const parsed = schema.safeParse(raw ?? {})
        if (!parsed.success) return INVALID_INPUT
        parsedInput = parsed.data
      } else if (!isEmptyPayload(raw)) {
        return INVALID_INPUT
      }

      try {
        return await run(parsedInput)
      } catch {
        return CALL_FAILED
      }
    })
  }

  // Local MCP Server + Client Installer
  handle(LOCAL_TOOLS_IPC.mcpStatus, 'mcpStatus', null, async () => ({
    ok: true,
    status: await deps.localMcp.getStatus()
  }))

  handle(LOCAL_TOOLS_IPC.mcpSetEnabled, 'mcpSetEnabled', LocalToolsTogglePayloadSchema, async (input) => ({
    ok: true,
    status: await deps.localMcp.setEnabled(input.enabled, input.port)
  }))

  handle(LOCAL_TOOLS_IPC.mcpInstallClient, 'mcpInstallClient', LocalToolsClientPayloadSchema, async (input) => {
    const res = await deps.localMcp.installClient(input.clientId)
    return { ok: true, status: res.status, ...(res.backupPath ? { backupPath: res.backupPath } : {}) }
  })

  handle(LOCAL_TOOLS_IPC.mcpUninstallClient, 'mcpUninstallClient', LocalToolsClientPayloadSchema, async (input) => {
    const res = await deps.localMcp.uninstallClient(input.clientId)
    return { ok: true, status: res.status, ...(res.backupPath ? { backupPath: res.backupPath } : {}) }
  })

  // Meeting Webhooks
  handle(LOCAL_TOOLS_IPC.webhooksList, 'webhooksList', null, async () => ({
    ok: true,
    webhooks: await deps.webhooks.list()
  }))

  handle(LOCAL_TOOLS_IPC.webhooksSave, 'webhooksSave', LocalToolsSaveWebhookPayloadSchema, async (input) => ({
    ok: true,
    webhook: await deps.webhooks.save(input)
  }))

  handle(LOCAL_TOOLS_IPC.webhooksRemove, 'webhooksRemove', LocalToolsIdPayloadSchema, async (input) => {
    const removed = await deps.webhooks.remove(input.id)
    return removed ? { ok: true } : NOT_FOUND
  })

  handle(LOCAL_TOOLS_IPC.webhooksTest, 'webhooksTest', LocalToolsIdPayloadSchema, async (input) => {
    const result = await deps.webhooks.test(input.id)
    return result ? { ok: true, result } : NOT_FOUND
  })

  handle(LOCAL_TOOLS_IPC.webhooksDeliveries, 'webhooksDeliveries', null, async () => ({
    ok: true,
    deliveries: await deps.webhooks.listDeliveries()
  }))

  // Voice Command Routes
  handle(LOCAL_TOOLS_IPC.voiceRoutesList, 'voiceRoutesList', null, async () => ({
    ok: true,
    routes: await deps.voiceRoutes.list()
  }))

  handle(LOCAL_TOOLS_IPC.voiceRoutesSave, 'voiceRoutesSave', LocalToolsSaveVoiceRoutePayloadSchema, async (input) => ({
    ok: true,
    route: await deps.voiceRoutes.save(input)
  }))

  handle(LOCAL_TOOLS_IPC.voiceRoutesRemove, 'voiceRoutesRemove', LocalToolsIdPayloadSchema, async (input) => {
    const removed = await deps.voiceRoutes.remove(input.id)
    return removed ? { ok: true } : NOT_FOUND
  })

  // Phone Companion
  handle(LOCAL_TOOLS_IPC.phoneStatus, 'phoneStatus', null, async () => ({
    ok: true,
    status: await deps.phoneCompanion.getStatus()
  }))

  handle(LOCAL_TOOLS_IPC.phoneSetEnabled, 'phoneSetEnabled', LocalToolsTogglePayloadSchema, async (input) => ({
    ok: true,
    status: await deps.phoneCompanion.setEnabled(input.enabled, input.port)
  }))

  handle(LOCAL_TOOLS_IPC.phoneRotatePin, 'phoneRotatePin', null, async () => ({
    ok: true,
    status: await deps.phoneCompanion.rotatePin()
  }))
}
