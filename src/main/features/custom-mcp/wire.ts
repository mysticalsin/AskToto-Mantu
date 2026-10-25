import { withMcpClient } from '../../mcp/mcpClient'
import type { CustomMcpWire } from './custom-mcp-service'

const LIST_TIMEOUT_MS = 15_000
const CALL_TIMEOUT_MS = 30_000
/** Hard byte caps applied while the body streams, before the SDK reads or parses it (G63-4). */
export const LIST_RESPONSE_MAX_BYTES = 1024 * 1024
export const CALL_RESPONSE_MAX_BYTES = 512 * 1024

/** Production wire: the shared MCP session (redirects refused, DNS pinned, bounded) plus the per-address policy guard. */
export function createHttpsWire(): CustomMcpWire {
  return {
    async listTools(target) {
      return withMcpClient(
        target.url,
        target.headers,
        LIST_TIMEOUT_MS,
        async (client, opts) => (await client.listTools(undefined, opts)).tools,
        { addressGuard: target.guard, maxResponseBytes: LIST_RESPONSE_MAX_BYTES }
      )
    },
    async callTool(target, name, args) {
      return withMcpClient(
        target.url,
        target.headers,
        CALL_TIMEOUT_MS,
        async (client, opts) => {
          // Only the two fields the service reads cross this seam.
          const result = (await client.callTool({ name, arguments: args }, undefined, opts)) as {
            isError?: boolean
            content?: unknown
          }
          return { isError: result.isError === true, content: result.content }
        },
        { addressGuard: target.guard, maxResponseBytes: CALL_RESPONSE_MAX_BYTES }
      )
    }
  }
}
