/**
 * The CRM and task-manager push. Every write needs the person's OK on a card, so a push is sent once or reported:
 * nothing is kept to send later. Older versions kept failed pushes, with their text, in a queue file that could
 * never deliver them; that file is removed at start.
 */
import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { HUBSPOT_MCP_ENDPOINT, mcpEndpointError } from '@shared/brain-connectors'
import { McpConnectionKindSchema, type Settings } from '@shared/ipc'
import { estimateMcpPushMinutes } from '@shared/time-saved-events'
import { type McpCallResult, mcpCallRuntime, mcpTargetFor } from '../features/connectors/mcp-call-runtime'
import { createMcpPushTransport } from '../features/connectors/mcp-refresh-transport'
import { auditLog, mainLog } from '../logger'
import { buildCrmIngestEvent, shouldIngestCrm } from '../operator-crm'
import { recordOperatorCrmSend } from '../operator-ingest'
import { appendTimeSavedEvent } from '../time-saved-log'

export function resolveMcpEndpoint(connectionId: string, typed: string): { url: string; error: string | null } {
  const url = connectionId === 'hubspot' ? HUBSPOT_MCP_ENDPOINT : typed
  const kind = McpConnectionKindSchema.safeParse(connectionId)
  const kindName = kind.success ? kind.data : 'custom'
  return { url, error: mcpEndpointError(kindName, url) }
}

export function inferMcpPushActionKind(toolName: string): 'create_task' | 'update_deal' | 'log_note' {
  const t = toolName.toLowerCase()
  if (t.includes('deal')) return 'update_deal'
  if (t.includes('task')) return 'create_task'
  return 'log_note'
}

/** Names one push by its content, for the Operator record and the in-flight guard. */
export function outboundActionId(input: {
  kind: string
  toolName: string
  meetingFile?: string
  payload: Record<string, unknown>
}): string {
  const basis = JSON.stringify([input.kind, input.toolName, input.meetingFile ?? '', input.payload])
  return createHash('sha256').update(basis).digest('hex').slice(0, 24)
}

/**
 * A refusal of ours already says that nothing changed, and one from the tool is a plain "Not sent". Any other
 * failure (a dropped connection, a 502, a timeout) may have arrived, so it never claims the push was not sent.
 */
function notSent(result: McpCallResult): McpCallResult {
  if (result.ok || result.refusal) return result
  const lead = result.toolRefused ? 'Not sent.' : 'Not confirmed as sent. Check the tool before you push again.'
  return { ...result, error: `${lead} ${result.error ?? ''}`.trim() }
}

const inFlight = new Set<string>()

export interface McpPushInput {
  conn: Settings['mcpConnections'][number]
  connectionId: string
  toolName: string
  args: Record<string, unknown>
  /** Basename only. */
  meetingFile?: string
  ownerWebContentsId: number
  recheck: () => Promise<string | null>
  getSettings: () => Settings
}

/** Classify, confirm on the owner's card and send, once. A second click while it is in flight is refused. */
export async function runMcpPush(input: McpPushInput): Promise<McpCallResult> {
  const { conn, connectionId, toolName, args, meetingFile, ownerWebContentsId, recheck, getSettings } = input
  const id = outboundActionId({ kind: conn.kind, toolName, meetingFile, payload: args })
  if (inFlight.has(id)) return { ok: false, error: 'This push is already being sent.' }
  inFlight.add(id)
  const started = Date.now()
  let r: McpCallResult
  try {
    r = await mcpCallRuntime().write({
      target: mcpTargetFor(conn),
      toolName,
      args,
      ownerWebContentsId,
      recheck,
      transport: createMcpPushTransport(conn)
    })
  } catch (e) {
    r = { ok: false, error: e instanceof Error ? e.message : String(e) }
  } finally {
    inFlight.delete(id)
  }
  auditLog('mcp.push', { connectionId, tool: toolName, ok: r.ok })
  if (shouldIngestCrm(false)) {
    void recordOperatorCrmSend(
      getSettings(),
      buildCrmIngestEvent({
        id,
        ok: r.ok,
        title: typeof args.title === 'string' ? args.title : undefined,
        connector: connectionId,
        meetingFile,
        action: inferMcpPushActionKind(toolName),
        attempt: 1,
        latencyMs: Date.now() - started,
        result: r.result,
        error: r.error
      })
    )
  }
  if (r.ok) {
    appendTimeSavedEvent({
      kind: 'mcp-push',
      estimatedMinutes: estimateMcpPushMinutes(),
      connector: connectionId === 'bidstack' ? 'bidstack' : 'none',
      ids: { tool: toolName }
    })
  }
  return notSent(r)
}

/** The Operator can ask for a retry, but only the person can confirm a send: answer that it was not sent. */
export function createOperatorCrmRetry(getSettings: () => Settings): (ids: string[]) => Promise<void> {
  return async (ids) => {
    for (const id of new Set(ids.filter(Boolean))) {
      await recordOperatorCrmSend(getSettings(), {
        id,
        status: 'failed',
        error: 'Not sent: each push needs confirmation. Push again from Métis.'
      })
    }
  }
}

/** The queue older versions wrote held the text of failed and cancelled pushes in plain JSON. */
export async function removeLegacyPushQueue(userData: string): Promise<void> {
  const file = join(userData, 'mcp-push-queue.json')
  for (const path of [file, `${file}.tmp`]) {
    try {
      await rm(path, { force: true })
    } catch (e) {
      mainLog.warn('[mcp-push] old queue file not removed', e instanceof Error ? e.message : String(e))
    }
  }
}
