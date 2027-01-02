import { z } from 'zod'

/**
 * Shared contracts for Track B local developer & companion tools:
 * Local MCP Server, 1-click AI client installer, HMAC meeting webhooks,
 * voice command routes, and LAN Phone Companion.
 */

export const LOCAL_TOOLS_IPC = {
  mcpStatus: 'local-tools:mcp-status',
  mcpSetEnabled: 'local-tools:mcp-set-enabled',
  mcpInstallClient: 'local-tools:mcp-install-client',
  mcpUninstallClient: 'local-tools:mcp-uninstall-client',
  webhooksList: 'local-tools:webhooks-list',
  webhooksSave: 'local-tools:webhooks-save',
  webhooksRemove: 'local-tools:webhooks-remove',
  webhooksTest: 'local-tools:webhooks-test',
  webhooksDeliveries: 'local-tools:webhooks-deliveries',
  voiceRoutesList: 'local-tools:voice-routes-list',
  voiceRoutesSave: 'local-tools:voice-routes-save',
  voiceRoutesRemove: 'local-tools:voice-routes-remove',
  phoneStatus: 'local-tools:phone-status',
  phoneSetEnabled: 'local-tools:phone-set-enabled',
  phoneRotatePin: 'local-tools:phone-rotate-pin'
} as const

export const MCP_CLIENT_IDS = [
  'claude-code',
  'codex',
  'cursor',
  'vscode',
  'windsurf',
  'antigravity',
  'claude-desktop',
  'gemini-cli'
] as const

export const McpClientIdSchema = z.enum(MCP_CLIENT_IDS)
export type McpClientId = z.infer<typeof McpClientIdSchema>

export const McpClientStatusSchema = z.object({
  id: McpClientIdSchema,
  label: z.string().min(1).max(60),
  detected: z.boolean(),
  installed: z.boolean(),
  /** Installed, but it cannot connect: no server runs, or it has another address or key. */
  outdated: z.boolean().optional(),
  configPath: z.string().min(1),
  detail: z.string().max(160).optional()
})
export type McpClientStatus = z.infer<typeof McpClientStatusSchema>

export const LocalMcpStatusSchema = z.object({
  enabled: z.boolean(),
  port: z.number().int().min(0).max(65535),
  url: z.string(),
  tokenPreview: z.string(),
  clients: z.array(McpClientStatusSchema)
})
export type LocalMcpStatus = z.infer<typeof LocalMcpStatusSchema>

export const MEETING_WEBHOOK_EVENTS = ['meeting.started', 'meeting.completed', 'meeting.recap_ready'] as const

export const MeetingWebhookEventSchema = z.enum(MEETING_WEBHOOK_EVENTS)
export type MeetingWebhookEvent = z.infer<typeof MeetingWebhookEventSchema>

export const MeetingWebhookConfigSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(80),
  url: z.string().trim().min(1).max(512),
  secretRef: z.string().max(128),
  events: z.array(MeetingWebhookEventSchema).min(1),
  enabled: z.boolean()
})
export type MeetingWebhookConfig = z.infer<typeof MeetingWebhookConfigSchema>

export const WebhookDeliveryStatusSchema = z.enum(['pending', 'delivered', 'failed'])
export type WebhookDeliveryStatus = z.infer<typeof WebhookDeliveryStatusSchema>

export const WebhookDeliveryRecordSchema = z.object({
  id: z.string().min(1).max(64),
  webhookId: z.string().min(1).max(64),
  event: MeetingWebhookEventSchema,
  url: z.string().min(1).max(512),
  status: WebhookDeliveryStatusSchema,
  attempts: z.number().int().min(0),
  httpStatus: z.number().int().optional(),
  lastError: z.string().max(240).optional(),
  nextAttemptAt: z.number().int(),
  createdAt: z.number().int(),
  updatedAt: z.number().int()
})
export type WebhookDeliveryRecord = z.infer<typeof WebhookDeliveryRecordSchema>

export const WebhookTestResultSchema = z.object({
  ok: z.boolean(),
  httpStatus: z.number().int().optional(),
  latencyMs: z.number().int().min(0),
  error: z.string().max(240).optional()
})
export type WebhookTestResult = z.infer<typeof WebhookTestResultSchema>

export const VoiceCommandTargetKindSchema = z.enum(['webhook', 'cli'])
export type VoiceCommandTargetKind = z.infer<typeof VoiceCommandTargetKindSchema>

export const VoiceCommandRouteSchema = z.object({
  id: z.string().min(1).max(64),
  triggerPhrase: z.string().trim().min(1).max(120),
  targetKind: VoiceCommandTargetKindSchema,
  target: z.string().trim().min(1).max(512),
  enabled: z.boolean()
})
export type VoiceCommandRoute = z.infer<typeof VoiceCommandRouteSchema>

export const PhoneCaptureKindSchema = z.enum(['memo', 'dictation'])
export type PhoneCaptureKind = z.infer<typeof PhoneCaptureKindSchema>

export const PhoneCaptureItemSchema = z.object({
  id: z.string().min(1).max(64),
  kind: PhoneCaptureKindSchema,
  text: z.string().max(20000),
  durationMs: z.number().int().min(0).optional(),
  receivedAt: z.number().int(),
  clientLabel: z.string().max(80).optional()
})
export type PhoneCaptureItem = z.infer<typeof PhoneCaptureItemSchema>

export const PhoneCompanionStatusSchema = z.object({
  enabled: z.boolean(),
  url: z.string(),
  pairingPin: z.string(),
  qrSvg: z.string(),
  connectedClients: z.number().int().min(0),
  recentCaptures: z.array(PhoneCaptureItemSchema)
})
export type PhoneCompanionStatus = z.infer<typeof PhoneCompanionStatusSchema>

// Strict IPC payload schemas
export const LocalToolsTogglePayloadSchema = z
  .object({
    enabled: z.boolean(),
    port: z.number().int().min(0).max(65535).optional()
  })
  .strict()

export const LocalToolsClientPayloadSchema = z
  .object({
    clientId: McpClientIdSchema
  })
  .strict()

export const LocalToolsSaveWebhookPayloadSchema = z
  .object({
    id: z.string().min(1).max(64).optional(),
    name: z.string().trim().min(1).max(80),
    url: z.string().trim().min(1).max(512),
    secret: z.string().max(256).optional(),
    secretRef: z.string().max(128).optional(),
    events: z.array(MeetingWebhookEventSchema).min(1),
    enabled: z.boolean()
  })
  .strict()

export const LocalToolsIdPayloadSchema = z
  .object({
    id: z.string().min(1).max(64)
  })
  .strict()

export const LocalToolsSaveVoiceRoutePayloadSchema = z
  .object({
    id: z.string().min(1).max(64).optional(),
    triggerPhrase: z.string().trim().min(1).max(120),
    targetKind: VoiceCommandTargetKindSchema,
    target: z.string().trim().min(1).max(512),
    enabled: z.boolean()
  })
  .strict()

export type LocalToolsErrorCode = 'auth_required' | 'invalid_input' | 'not_found' | 'call_failed'

export type LocalToolsResult<T> = ({ ok: true } & T) | { ok: false; error: LocalToolsErrorCode; message?: string }

export interface LocalToolsApi {
  mcpStatus(): Promise<LocalToolsResult<{ status: LocalMcpStatus }>>
  mcpSetEnabled(enabled: boolean, port?: number): Promise<LocalToolsResult<{ status: LocalMcpStatus }>>
  mcpInstallClient(clientId: McpClientId): Promise<LocalToolsResult<{ status: LocalMcpStatus; backupPath?: string }>>
  mcpUninstallClient(clientId: McpClientId): Promise<LocalToolsResult<{ status: LocalMcpStatus; backupPath?: string }>>
  webhooksList(): Promise<LocalToolsResult<{ webhooks: MeetingWebhookConfig[] }>>
  webhooksSave(
    input: z.infer<typeof LocalToolsSaveWebhookPayloadSchema>
  ): Promise<LocalToolsResult<{ webhook: MeetingWebhookConfig }>>
  webhooksRemove(id: string): Promise<LocalToolsResult<Record<string, never>>>
  webhooksTest(id: string): Promise<LocalToolsResult<{ result: WebhookTestResult }>>
  webhooksDeliveries(): Promise<LocalToolsResult<{ deliveries: WebhookDeliveryRecord[] }>>
  voiceRoutesList(): Promise<LocalToolsResult<{ routes: VoiceCommandRoute[] }>>
  voiceRoutesSave(
    input: z.infer<typeof LocalToolsSaveVoiceRoutePayloadSchema>
  ): Promise<LocalToolsResult<{ route: VoiceCommandRoute }>>
  voiceRoutesRemove(id: string): Promise<LocalToolsResult<Record<string, never>>>
  phoneStatus(): Promise<LocalToolsResult<{ status: PhoneCompanionStatus }>>
  phoneSetEnabled(enabled: boolean, port?: number): Promise<LocalToolsResult<{ status: PhoneCompanionStatus }>>
  phoneRotatePin(): Promise<LocalToolsResult<{ status: PhoneCompanionStatus }>>
}
