import { mcpEndpointError } from '@shared/brain-connectors'
import type { McpConnection } from '@shared/mcp-connections'
import { getMcpApiKey } from '../../mcp/mcpSecrets'
import { resolvePipedreamBearerToken } from '../../mcp/pipedream-oauth'
import { pushTransport, type McpTransport } from './mcp-call-runtime'
import { writeOdooMeeting } from './odoo-jsonrpc-write'

/**
 * The transport for a saved MCP connection. The stored key is applied in memory.
 * A named auth header is added here and is never written into the saved headers.
 * Odoo connections configured via JSON-RPC (`odooDatabase` + `odooLogin`) write through
 * pinned HTTPS JSON-RPC; Odoo MCP Server connections write through the MCP protocol.
 */
export function createMcpPushTransport(
  conn: Pick<McpConnection, 'id' | 'kind' | 'endpointUrl' | 'extraHeaders' | 'label'> & {
    authHeaderName?: string
    odooDatabase?: string
    odooLogin?: string
  }
): McpTransport {
  return async (toolName, args) => {
    // A row saved before the address rule keeps its key, and nothing is sent until the address is changed.
    const refused = mcpEndpointError(conn.kind, conn.endpointUrl)
    if (refused) return { ok: false, error: refused }
    const usesPipedreamOAuth =
      conn.id === 'pipedream' ||
      (conn.kind === 'odoo' && /^https:\/\/(?:remote\.)?mcp\.pipedream\.net(?:\/|$)/i.test(conn.endpointUrl))
    const key = usesPipedreamOAuth ? await resolvePipedreamBearerToken() : getMcpApiKey(conn.id)
    if (conn.kind === 'odoo' && conn.odooDatabase?.trim() && conn.odooLogin?.trim()) {
      return writeOdooMeeting(conn, toolName, args, { fetch, apiKey: key })
    }
    const headers = { ...conn.extraHeaders }
    const named = conn.authHeaderName?.trim()
    if (named && key && !/^authorization$/i.test(named)) headers[named] = key
    const send = pushTransport(conn.endpointUrl, key, headers, conn.label, {
      allowEmptyKey: conn.kind === 'custom' && !key
    })
    return send(toolName, args, undefined)
  }
}
