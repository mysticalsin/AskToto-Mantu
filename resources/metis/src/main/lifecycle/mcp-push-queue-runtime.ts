import { HUBSPOT_MCP_ENDPOINT, mcpEndpointError } from '@shared/brain-connectors'
import { McpConnectionKindSchema, type Settings } from '@shared/ipc'
import { mcpCallRuntime, mcpTargetFor } from '../features/connectors/mcp-call-runtime'
import { createMcpPushTransport } from '../features/connectors/mcp-refresh-transport'
import { hasMcpApiKey } from '../mcp/mcpSecrets'
import { pushQueue, type OutboundAction, type OutboundActionKind } from '../mcp/pushQueue'
import { meetingFileHash, operatorRetryEvent } from '../operator-crm'
import { recordOperatorCrmSend } from '../operator-ingest'
import { isMeetingConfidentialOnDisk } from '../recall'

export function resolveMcpEndpoint(connectionId: string, typed: string): { url: string; error: string | null } {
  const url = connectionId === 'hubspot' ? HUBSPOT_MCP_ENDPOINT : typed
  const kind = McpConnectionKindSchema.safeParse(connectionId)
  const kindName = kind.success ? kind.data : 'custom'
  return { url, error: mcpEndpointError(kindName, url) }
}

export function inferMcpPushActionKind(toolName: string): OutboundActionKind {
  const t = toolName.toLowerCase()
  if (t.includes('deal')) return 'update_deal'
  if (t.includes('task')) return 'create_task'
  return 'log_note'
}

export interface McpPushQueueDeps {
  getSettings: () => Settings
  mcpLabelFor: (connectionId: string) => string
  auditLog: (event: string, data: Record<string, unknown>) => void
}

export function createMcpPushQueueHandlers(deps: McpPushQueueDeps): {
  retryOutboundAction: (action: OutboundAction) => Promise<{ ok: boolean; error?: string }>
  applyOperatorCrmRetries: (ids: string[]) => Promise<void>
} {
  const { getSettings, mcpLabelFor, auditLog } = deps

  const retryOutboundAction = async (action: OutboundAction): Promise<{ ok: boolean; error?: string }> => {
    // Re-check disk on every retry tick so a meeting flagged confidential after enqueue never leaves.
    if (action.meetingFile && (await isMeetingConfidentialOnDisk(getSettings(), action.meetingFile))) {
      auditLog('mcp.push.skipped_confidential', { kind: action.kind, action: action.action, source: 'disk' })
      return { ok: true }
    }
    const s = getSettings()
    const conn = s.mcpConnections.find((c) => c.kind === action.kind)
    if (!conn || !conn.connected || !conn.endpointUrl || !hasMcpApiKey(conn.id)) {
      return { ok: false, error: `${mcpLabelFor(action.kind)} is no longer connected.` }
    }
    const retried = await mcpCallRuntime().write({
      target: mcpTargetFor(conn),
      toolName: action.toolName,
      args: action.payload,
      transport: createMcpPushTransport(conn)
    })
    return { ok: retried.ok, ...(retried.error ? { error: retried.error } : {}) }
  }

  const applyOperatorCrmRetries = async (ids: string[]): Promise<void> => {
    const unique = [...new Set(ids.filter(Boolean))]
    if (!unique.length) return
    const settings = getSettings()
    for (const id of unique) {
      const action = pushQueue.requeue(id)
      if (!action) continue
      const title = typeof action.payload.title === 'string' ? action.payload.title : undefined
      const started = Date.now()
      await recordOperatorCrmSend(settings, {
        id,
        status: 'in_progress',
        title,
        connector: action.kind,
        meetingHash: meetingFileHash(action.meetingFile),
        action: action.action,
        attempt: 1
      })
      const batch = await pushQueue.processIds([id], retryOutboundAction)
      const done = operatorRetryEvent({
        id,
        title,
        connector: action.kind,
        meetingFile: action.meetingFile,
        action: action.action,
        latencyMs: Date.now() - started,
        busy: batch.busy,
        one: batch.results[0]
      })
      if (done) await recordOperatorCrmSend(settings, done)
    }
  }

  return { retryOutboundAction, applyOperatorCrmRetries }
}
