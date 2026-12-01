import type { McpConnection } from '@shared/mcp-connections'
import { getMcpApiKey } from '../../mcp/mcpSecrets'
import { resolvePipedreamBearerToken } from '../../mcp/pipedream-oauth'
import { pushTransport, type McpTransport } from './mcp-call-runtime'

/**
 * The transport for a saved MCP connection. The stored key is applied in memory.
 * A named auth header is added here and is never written into the saved headers.
 */
export function createMcpPushTransport(
  conn: Pick<McpConnection, 'id' | 'kind' | 'endpointUrl' | 'extraHeaders' | 'label'> & {
    authHeaderName?: string
  }
): McpTransport {
  return async (toolName, args) => {
    const key = conn.id === 'pipedream' ? await resolvePipedreamBearerToken() : getMcpApiKey(conn.id)
    const headers = { ...conn.extraHeaders }
    const named = conn.authHeaderName?.trim()
    if (named && key && !/^authorization$/i.test(named)) headers[named] = key
    const send = pushTransport(conn.endpointUrl, key, headers, conn.label, {
      allowEmptyKey: conn.kind === 'custom' && !key
    })
    return send(toolName, args, undefined)
  }
}
