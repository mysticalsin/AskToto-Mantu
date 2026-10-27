import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { RequestOptions } from '@modelcontextprotocol/sdk/shared/protocol.js'
import { withMcpClient } from '../../mcp/mcpClient'
import type { CustomMcpWire, WireTarget } from './custom-mcp-service'
import { SessionAbortedError, ToolListTooLargeError, ToolsCapabilityMissingError } from './session'
import { StdioTransport, type StdioChild, type StdioSpawn } from './stdio-transport'

const LIST_TIMEOUT_MS = 15_000
const CALL_TIMEOUT_MS = 30_000
/** Hard byte caps applied while the body streams, before the SDK reads or parses it (G63-4). */
export const LIST_RESPONSE_MAX_BYTES = 1024 * 1024
export const CALL_RESPONSE_MAX_BYTES = 512 * 1024

/** `tools/list` pages followed before a server is refused as runaway. */
export const LIST_MAX_PAGES = 10

/** Only set when the caller supplied a signal, so an unsignalled call keeps its exact option shape. */
const signalOption = (target: WireTarget): { signal?: AbortSignal } => (target.signal ? { signal: target.signal } : {})

type McpSession = Pick<Client, 'getServerCapabilities' | 'listTools' | 'callTool'>

/** Capability check, then every `tools/list` page (bounded by page count and the policy tool limit). */
async function listAllTools(
  client: McpSession,
  opts: RequestOptions,
  maxTools: number | undefined
): Promise<unknown[]> {
  if (!client.getServerCapabilities()?.tools) throw new ToolsCapabilityMissingError()
  const tools: unknown[] = []
  let cursor: string | undefined
  for (let page = 0; page < LIST_MAX_PAGES; page++) {
    const res = await client.listTools(cursor === undefined ? undefined : { cursor }, opts)
    tools.push(...res.tools)
    if (maxTools !== undefined && tools.length > maxTools) throw new ToolListTooLargeError()
    if (!res.nextCursor) return tools
    cursor = res.nextCursor
  }
  throw new ToolListTooLargeError()
}

/** Only the two fields the service reads cross this seam. */
async function callOne(client: McpSession, opts: RequestOptions, name: string, args: Record<string, unknown>) {
  const result = (await client.callTool({ name, arguments: args }, undefined, opts)) as {
    isError?: boolean
    content?: unknown
  }
  return { isError: result.isError === true, content: result.content }
}

/** Production wire: the shared MCP session (redirects refused, DNS pinned, bounded) plus the per-address policy guard. */
export function createHttpsWire(): CustomMcpWire {
  return {
    async listTools(target) {
      return withMcpClient(
        target.url,
        target.headers,
        LIST_TIMEOUT_MS,
        (client, opts) => listAllTools(client, opts, target.maxTools),
        { addressGuard: target.guard, maxResponseBytes: LIST_RESPONSE_MAX_BYTES, ...signalOption(target) }
      )
    },
    async callTool(target, name, args) {
      return withMcpClient(
        target.url,
        target.headers,
        CALL_TIMEOUT_MS,
        (client, opts) => callOne(client, opts, name, args),
        { addressGuard: target.guard, maxResponseBytes: CALL_RESPONSE_MAX_BYTES, ...signalOption(target) }
      )
    }
  }
}

export interface StdioWireDeps {
  spawn: StdioSpawn
  /** Kills the child and its descendants (`killTree` in win-spawn, bound to the platform). */
  killTree: (child: StdioChild) => void
  graceMs?: number
}

/**
 * One stdio session: `prepare` (the launch gate's pin, ACL and hash check) runs immediately before the spawn, the
 * transport enforces the line cap, and a caller abort closes the transport, which kills the process tree once.
 */
async function withStdioClient<T>(
  deps: StdioWireDeps,
  target: WireTarget,
  timeoutMs: number,
  maxLineBytes: number,
  fn: (client: Client, opts: RequestOptions) => Promise<T>
): Promise<T> {
  const prepared = await target.stdio!.prepare()
  if (target.signal?.aborted) throw new SessionAbortedError()
  const transport = new StdioTransport({
    command: prepared.command,
    args: prepared.args,
    env: prepared.env,
    ...(prepared.cwd === undefined ? {} : { cwd: prepared.cwd }),
    ...(prepared.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    spawn: deps.spawn,
    killTree: deps.killTree,
    maxLineBytes,
    ...(deps.graceMs === undefined ? {} : { graceMs: deps.graceMs })
  })
  const client = new Client({ name: 'asktoto', version: '1.0.0' }, { capabilities: {} })
  const opts: RequestOptions = { timeout: timeoutMs, ...signalOption(target) }
  const onAbort = (): void => void transport.close()
  target.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    await client.connect(transport, opts)
    return await fn(client, opts)
  } finally {
    target.signal?.removeEventListener('abort', onAbort)
    await client.close().catch(() => undefined)
  }
}

/** Wire selection: a target carrying `stdio` goes through StdioTransport, everything else through the https session. */
export function createWire(deps: { stdio?: StdioWireDeps } = {}): CustomMcpWire {
  const https = createHttpsWire()
  const stdio = deps.stdio
  return {
    listTools: (target) =>
      target.stdio && stdio
        ? withStdioClient(stdio, target, LIST_TIMEOUT_MS, LIST_RESPONSE_MAX_BYTES, (c, o) =>
            listAllTools(c, o, target.maxTools)
          )
        : target.stdio
          ? Promise.reject(new Error('stdio is not available'))
          : https.listTools(target),
    callTool: (target, name, args) =>
      target.stdio && stdio
        ? withStdioClient(stdio, target, CALL_TIMEOUT_MS, CALL_RESPONSE_MAX_BYTES, (c, o) => callOne(c, o, name, args))
        : target.stdio
          ? Promise.reject(new Error('stdio is not available'))
          : https.callTool(target, name, args)
  }
}
