/**
 * Admin catalog of admitted custom MCP servers.
 * A tile carries no path, hash, argument, environment name, URL path, query or scope.
 * Main builds the transport when the owner drafts a tile.
 */
import { createHash } from 'node:crypto'
import {
  CUSTOM_MCP_CATALOG_ID,
  CustomMcpAuthSchema,
  CustomMcpDraftPayloadSchema,
  type CustomMcpAuth,
  type CustomMcpCatalogEntry,
  type CustomMcpDraftFromCatalogPayload,
  type CustomMcpDraftPayload,
  type CustomMcpResponse,
  type CustomMcpTransport,
  type CustomMcpView
} from '@shared/custom-mcp'
import type { CustomMcpService } from './custom-mcp-service'
import { serverKey, type CustomMcpPolicy, type PolicyServer } from './policy'
import type { CustomMcpRegistry, Registration } from './registry'
import { toView } from './view'

const NODE_SCRIPT = /\.(?:mjs|cjs|js)$/i

export interface CatalogDraftDeps {
  policy(): CustomMcpPolicy
  draft: CustomMcpService['draft']
  registry: Pick<CustomMcpRegistry, 'list'>
  /** Repeat drafts build the same view the service would. Absent means no stored secret. */
  hasSecret?(id: string): boolean
}

const refused = (error: 'not_found' | 'invalid_input') => ({ ok: false as const, error })

function catalogKey(server: PolicyServer): string {
  return createHash('sha256').update(serverKey(server)).digest('hex').slice(0, 24)
}

function admittedServers(policy: CustomMcpPolicy): readonly PolicyServer[] {
  if (!policy.allow || policy.killSwitch || policy.servers === null) return []
  return policy.servers.filter((server) => server.kind === 'url' || policy.allowStdio)
}

function httpsHost(url: string): string | null {
  try {
    const host = new URL(url).hostname
    return host || null
  } catch {
    return null
  }
}

function tileTarget(server: PolicyServer): string | null {
  if (server.kind === 'command') return 'This device'
  return httpsHost(server.url)
}

/** The sign-in the company decided by naming one scope. A scope Métis cannot sign in to, like one of Graph, decides nothing. */
function decidedAuth(server: PolicyServer): CustomMcpAuth | null {
  if (server.kind !== 'url' || server.scopes?.length !== 1) return null
  const parsed = CustomMcpAuthSchema.safeParse({ type: 'entra', scope: server.scopes[0] })
  return parsed.success ? parsed.data : null
}

function tileAuth(server: PolicyServer): CustomMcpCatalogEntry['auth'] {
  if (server.kind === 'command') return 'none'
  return decidedAuth(server) ? 'entra' : 'choose'
}

/**
 * Is this row the server as the company approves it now? Main built its transport, so it compares exactly. A blocked row
 * never runs again, also when the company allows the server once more, so it does not count.
 */
const isRowOf = (server: PolicyServer, row: Pick<Registration, 'transport' | 'state'>): boolean =>
  row.state !== 'policy_blocked' && JSON.stringify(row.transport) === JSON.stringify(transportFor(server))

function toEntry(server: PolicyServer): CustomMcpCatalogEntry | null {
  const target = tileTarget(server)
  if (!target) return null
  return {
    key: catalogKey(server),
    label: server.label ?? target,
    transport: server.kind === 'url' ? 'https' : 'stdio',
    target,
    ...(server.catalog ? { catalogId: server.catalog } : {}),
    auth: tileAuth(server)
  }
}

/** Content-free tiles for the servers the current policy admits. Empty when custom MCP is closed. */
export function catalogEntries(
  policy: CustomMcpPolicy,
  registered: readonly Pick<Registration, 'transport' | 'state'>[] = []
): CustomMcpCatalogEntry[] {
  const entries: CustomMcpCatalogEntry[] = []
  for (const server of admittedServers(policy)) {
    const entry = toEntry(server)
    if (entry) entries.push(registered.some((row) => isRowOf(server, row)) ? { ...entry, added: true } : entry)
  }
  return entries
}

/** The transport main stores. A pinned script runs under node; any other pin runs as itself. */
export function transportFor(server: PolicyServer): CustomMcpTransport {
  if (server.kind === 'url') return { kind: 'https', url: server.url }
  const args = server.args ?? []
  if (NODE_SCRIPT.test(server.path)) {
    return { kind: 'stdio', executable: 'node', args: [server.path, ...args], env: {} }
  }
  return { kind: 'stdio', executable: server.path, args, env: {} }
}

/** The row drafted from this catalog entry, as long as it is the server as approved now. */
function preferred(rows: readonly Registration[], server: PolicyServer, catalogId: string): Registration | null {
  const matches = rows.filter((row) => row.catalogId === catalogId && isRowOf(server, row))
  return matches.find((row) => row.state === 'enabled') ?? matches[0] ?? null
}

function draftAuth(
  server: PolicyServer,
  input: CustomMcpDraftFromCatalogPayload
): { auth: CustomMcpAuth; secret?: string } | null {
  if (server.kind === 'command') return { auth: { type: 'none' } }
  const decided = decidedAuth(server)
  if (decided) return { auth: decided }
  const parsed = CustomMcpAuthSchema.safeParse(input.auth)
  if (!parsed.success || parsed.data.type === 'entra') return null
  if (parsed.data.type === 'none' || input.secret === undefined) return { auth: parsed.data }
  return { auth: parsed.data, secret: input.secret }
}

function draftPayload(server: PolicyServer, input: CustomMcpDraftFromCatalogPayload): CustomMcpDraftPayload | null {
  const entry = toEntry(server)
  const decided = draftAuth(server, input)
  if (!entry || !decided) return null
  const label = entry.label.trim().slice(0, 60)
  if (!label) return null
  const parsed = CustomMcpDraftPayloadSchema.safeParse({
    label,
    transport: transportFor(server),
    auth: decided.auth,
    ...(decided.secret !== undefined ? { secret: decided.secret } : {})
  })
  return parsed.success ? parsed.data : null
}

/** Draft the server behind a catalog key. The policy is read again on every call. */
export function createCatalogDraft(deps: CatalogDraftDeps) {
  const hasSecret = deps.hasSecret ?? (() => false)
  let tail: Promise<void> = Promise.resolve()
  const run = async (
    input: CustomMcpDraftFromCatalogPayload
  ): Promise<CustomMcpResponse<{ server: CustomMcpView }>> => {
    const server = admittedServers(deps.policy()).find((item) => catalogKey(item) === input.key)
    if (!server) return refused('not_found')
    const catalogId = server.catalog && CUSTOM_MCP_CATALOG_ID.test(server.catalog) ? server.catalog : undefined
    if (catalogId) {
      const existing = preferred(await deps.registry.list(), server, catalogId)
      if (existing) return { ok: true, server: toView(existing, hasSecret) }
    }
    const payload = draftPayload(server, input)
    return payload ? deps.draft(payload, catalogId) : refused('invalid_input')
  }
  return (input: CustomMcpDraftFromCatalogPayload) => {
    const job = tail.then(() => run(input))
    tail = job.then(
      () => undefined,
      () => undefined
    )
    return job
  }
}
