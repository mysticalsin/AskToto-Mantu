import { withMcpClient } from '../../mcp/mcpClient'
import type { CustomMcpWire, WireTarget } from './custom-mcp-service'
import { ToolListTooLargeError, ToolsCapabilityMissingError } from './session'

const LIST_TIMEOUT_MS = 15_000
const CALL_TIMEOUT_MS = 30_000
/** Hard byte caps applied while the body streams, before the SDK reads or parses it (G63-4). */
export const LIST_RESPONSE_MAX_BYTES = 1024 * 1024
export const CALL_RESPONSE_MAX_BYTES = 512 * 1024

/** `tools/list` pages followed before a server is refused as runaway. */
export const LIST_MAX_PAGES = 10

/** Only set when the caller supplied a signal, so an unsignalled call keeps its exact option shape. */
const signalOption = (target: WireTarget): { signal?: AbortSignal } => (target.signal ? { signal: target.signal } : {})

/** Production wire: the shared MCP session (redirects refused, DNS pinned, bounded) plus the per-address policy guard. */
export function createHttpsWire(): CustomMcpWire {
  return {
    async listTools(target) {
      return withMcpClient(
        target.url,
        target.headers,
        LIST_TIMEOUT_MS,
        async (client, opts) => {
          if (!client.getServerCapabilities()?.tools) throw new ToolsCapabilityMissingError()
          const tools: unknown[] = []
          let cursor: string | undefined
          for (let page = 0; page < LIST_MAX_PAGES; page++) {
            const res = await client.listTools(cursor === undefined ? undefined : { cursor }, opts)
            tools.push(...res.tools)
            if (target.maxTools !== undefined && tools.length > target.maxTools) throw new ToolListTooLargeError()
            if (!res.nextCursor) return tools
            cursor = res.nextCursor
          }
          throw new ToolListTooLargeError()
        },
        { addressGuard: target.guard, maxResponseBytes: LIST_RESPONSE_MAX_BYTES, ...signalOption(target) }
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
        { addressGuard: target.guard, maxResponseBytes: CALL_RESPONSE_MAX_BYTES, ...signalOption(target) }
      )
    }
  }
}
