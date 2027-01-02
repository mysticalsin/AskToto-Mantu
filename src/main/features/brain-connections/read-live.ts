/**
 * One coach read of a saved Brain connection.
 * Odoo uses JSON-RPC. A local program uses its pipes. Every other kind uses the MCP runtime.
 */
import type { McpConnection } from '@shared/mcp-connections'
import { getMcpApiKey } from '../../mcp/mcpSecrets'
import { createMcpPushTransport, mcpCallRuntime, mcpTargetFor, readOdooCoach, type OdooCoachDeps } from '../connectors'
import { readLocalProgram } from './local-program'
import { readBrainConnection } from './read'

function textOf(result: unknown): string | undefined {
  if (typeof result === 'string') return result
  if (!result || typeof result !== 'object') return undefined
  const content = (result as { content?: unknown }).content
  if (!Array.isArray(content)) return JSON.stringify(result).slice(0, 2000)
  const text = content
    .map((part) => (part && typeof part === 'object' ? (part as { text?: unknown }).text : ''))
    .filter((part): part is string => typeof part === 'string')
    .join('\n')
  return text || undefined
}

export interface SavedBrainReadDeps {
  fetch?: OdooCoachDeps['fetch']
  apiKey?: string
  httpsRead?: (
    conn: McpConnection,
    tool: string,
    args: Record<string, string>
  ) => Promise<{ ok: boolean; text?: string }>
}

export async function readSavedBrainConnection(
  conn: McpConnection,
  query: string,
  deps: SavedBrainReadDeps = {}
): Promise<string[]> {
  // JSON-RPC only for a direct Odoo (database and login), the same test the write side makes.
  if (conn.kind === 'odoo' && conn.odooDatabase?.trim() && conn.odooLogin?.trim()) {
    const read = await readOdooCoach(conn, query, {
      fetch: deps.fetch ?? fetch,
      apiKey: deps.apiKey !== undefined ? deps.apiKey : getMcpApiKey(conn.id)
    })
    return read.ok ? read.texts : []
  }
  if ((conn.commandArgv?.length ?? 0) > 0) {
    return readBrainConnection(conn.tools, query, (tool, args) => readLocalProgram(conn.id, tool, args))
  }
  const httpsRead =
    deps.httpsRead ??
    (async (row: McpConnection, tool: string, args: Record<string, string>) => {
      const result = await mcpCallRuntime().read({
        target: mcpTargetFor(row),
        toolName: tool,
        args,
        transport: createMcpPushTransport(row)
      })
      return { ok: result.ok, text: textOf(result.result) }
    })
  return readBrainConnection(conn.tools, query, (tool, args) => httpsRead(conn, tool, args))
}
