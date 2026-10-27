// Interfaces of the custom MCP service (wire, secrets, dependencies), split out of custom-mcp-service.ts unchanged so
// that file stays under the 800-line ratchet. custom-mcp-service.ts re-exports every name, so importers are unchanged.
import type { ConfirmOutcome, ConnectorAccountScope, ConnectorConfirmRequest } from '../connectors'
import type { CustomMcpAuditSink } from './audit'
import type { EntraBearer } from './entra-auth'
import type { CustomMcpPolicy } from './policy'
import type { CustomMcpRegistry } from './registry'
import type { StdioLauncher, StdioPrepare } from './stdio-launch'

export interface WireTarget {
  url: string
  headers: Record<string, string>
  guard: (ip: string) => Error | null
  /** Policy tool limit; the wire stops paginating past it. */
  maxTools?: number
  /** Caller cancellation (an Ask's cancel hold); aborts the session and any queued wait. */
  signal?: AbortSignal
  /** stdio registrations: `prepare` re-verifies pin, ACL and hash and is awaited right before every spawn. */
  stdio?: { prepare: StdioPrepare }
}

/** The only code that talks to a custom MCP server. Production: `createHttpsWire`; tests inject a fake. */
export interface CustomMcpWire {
  listTools(target: WireTarget): Promise<unknown[]>
  callTool(
    target: WireTarget,
    name: string,
    args: Record<string, unknown>
  ): Promise<{ isError?: boolean; content?: unknown }>
}

export interface CustomMcpSecrets {
  set(id: string, value: string): void
  get(id: string): string
  has(id: string): boolean
}

export interface CustomMcpServiceDeps {
  registry: CustomMcpRegistry
  policy(): CustomMcpPolicy
  /** Re-reads the policy sources (async file I/O) so the next synchronous `policy()` is fresh. */
  refreshPolicy?(): Promise<void>
  secrets: CustomMcpSecrets
  wire: CustomMcpWire
  /** Per-call Entra delegated token for `auth.type === 'entra'`. Absent = entra registrations cannot call. */
  entra?: EntraBearer
  /** The stdio launch gate. Absent = stdio stays refused whatever the policy says. */
  stdio?: StdioLauncher
  scope(): ConnectorAccountScope | null
  /** Content-free audit (ids, closed words, sizes); projected through the allowlist in `./audit` before it is used. */
  audit?: CustomMcpAuditSink
  now?(): number
  /**
   * The one connector confirm card broker (G64). Main mints and keeps the proposal id and nonce, pushes the card to
   * the owner window and resolves only on the owner's decision. Enabling a server and every write go through it.
   */
  confirm: { issue(request: ConnectorConfirmRequest): Promise<ConfirmOutcome> }
  /** The connector catalog revision the broker compares at decision time (the broker's own stale check). */
  catalogRevision(): number
  /** Owner reading the review: long enough to read a tool list. */
  reviewTtlMs?: number
}
