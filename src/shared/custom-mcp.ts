import { z } from 'zod'

/**
 * Custom MCP (G63): owner-registered MCP servers over https (or, behind an admin policy, stdio).
 * Types and IPC contracts only; every decision (policy, effect, approval) is made in main.
 */

export const CUSTOM_MCP_ID = /^cmcp-[a-f0-9]{24}$/
export const CUSTOM_MCP_MAX_PER_SCOPE = 8
export const CUSTOM_MCP_MAX_TOOLS = 64
/** How many tools may be turned on with "Use for Ask", over all servers: each one is asked with every typed question. */
export const CUSTOM_MCP_MAX_ASK_TOOLS = 3
/** `catalog` of the company's knowledge server. While it is on, Ask sends it each typed question without a tick. */
export const COMPANY_BRAIN_CATALOG_ID = 'company-brain'

export const CUSTOM_MCP_IPC = {
  list: 'custom-mcp:list',
  draft: 'custom-mcp:draft',
  refresh: 'custom-mcp:refresh',
  /** Asks main to draw the enable card. Returns after the owner's decision; carries and returns no authorising id. */
  requestEnable: 'custom-mcp:request-enable',
  disable: 'custom-mcp:disable',
  remove: 'custom-mcp:remove',
  /** Owner opt-in "Use for Ask" for read tools. Main validates class and shape; the renderer decides nothing. */
  setResearchTools: 'custom-mcp:set-research-tools',
  /** Content-free list of the servers the admin policy admits. */
  catalog: 'custom-mcp:catalog',
  /** Draft one admitted server. Main builds the transport; the renderer sends a key, not a path or URL. */
  draftFromCatalog: 'custom-mcp:draft-from-catalog'
} as const

/** Admin catalog id. Not an identity: `serverKey` stays the URL or the pinned command. */
export const CUSTOM_MCP_CATALOG_ID = /^[a-z][a-z0-9-]{1,31}$/

export const CUSTOM_MCP_REFUSALS = [
  'auth_required',
  'invalid_input',
  'not_found',
  'policy_blocked',
  'endpoint_refused',
  'too_many_servers',
  'too_many_tools',
  'probe_failed',
  'schema_invalid',
  'review_required',
  'review_expired',
  'catalog_changed',
  'tool_not_allowed',
  'not_approved',
  'call_failed',
  /** An approved write was cancelled after its request may have been sent: check before trying again. */
  'effect_uncertain',
  'response_too_large',
  /** A TLS trust failure typical of a corporate inspection proxy; carries no host or certificate text. */
  'tls_inspection'
] as const
export type CustomMcpRefusal = (typeof CUSTOM_MCP_REFUSALS)[number]

export const CUSTOM_MCP_STATES = [
  'draft',
  'probing',
  'review',
  'enabled',
  'degraded',
  'stale_catalog',
  'policy_blocked',
  'disabled'
] as const
export type CustomMcpState = (typeof CUSTOM_MCP_STATES)[number]

export const CustomMcpIdSchema = z.string().regex(CUSTOM_MCP_ID)
const ToolNameSchema = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/)

const ENTRA_API_SCOPE =
  /^api:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})$/i
const ENTRA_HTTPS_SCOPE =
  /^https:\/\/([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+)\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})$/i
/**
 * Microsoft-owned token audiences: a Microsoft token is never sent to a third-party MCP server. Covers SharePoint,
 * Azure (ARM, Key Vault, storage, API Management), Dynamics, Power BI, Teams/Skype, Outlook/Live/Office and Graph,
 * plus the .us and .cn sovereign variants.
 */
const MICROSOFT_OWNED_HOST =
  /(^|\.)(microsoft\.(com|us|cn)|microsoftonline\.(com|us|cn)|microsoftonline-p\.com|microsoftgraph\.(com|us|cn)|office\.(com|net|us|cn)|office365\.(com|us|cn)|sharepoint\.(com|us|cn)|sharepoint-df\.com|onmicrosoft\.(com|us|cn)|azure\.(com|net|us|cn)|azure-api\.(net|us|cn)|azurewebsites\.(net|us)|windows\.(net|com)|chinacloudapi\.cn|usgovcloudapi\.net|cloudapp\.(net|azure\.com)|dynamics\.(com|us|cn)|powerbi\.(com|us|cn)|skype\.com|live\.com|outlook\.(com|us|cn)|onedrive\.com|yammer\.com|visualstudio\.com|cloud\.microsoft|msft\.net|msauth\.net|msecnd\.net)$/i
/** Well-known Microsoft first-party application ids (Graph, SharePoint, Exchange, ARM, Key Vault, Power BI, Dynamics). */
const MICROSOFT_APP_IDS = new Set([
  '00000003-0000-0000-c000-000000000000',
  '00000003-0000-0ff1-ce00-000000000000',
  '00000002-0000-0ff1-ce00-000000000000',
  '00000002-0000-0000-c000-000000000000',
  '00000007-0000-0000-c000-000000000000',
  '00000009-0000-0000-c000-000000000000',
  '00000012-0000-0000-c000-000000000000',
  '797f4846-ba00-4fd7-ba43-dac1f8f63013',
  'cfa8b339-82a2-471a-a3c9-0fc0be7a4093'
])
/** Owner rule: never *.All, ReadWrite or .default scope names (case-insensitive, anywhere in the name). */
const FORBIDDEN_SCOPE_NAME = /\.all|readwrite|\.default/i

/**
 * A delegated Entra scope for one remote MCP resource: `api://<guid>/<name>` or `https://<host>/<name>`. `.default`,
 * *.All, ReadWrite, IP hosts, credentials, extra path segments and Microsoft-owned audiences (Graph, SharePoint,
 * Azure, Teams, ...) are refused.
 */
export function isEntraResourceScope(scope: unknown): scope is string {
  if (typeof scope !== 'string' || scope.length > 256) return false
  const api = ENTRA_API_SCOPE.exec(scope)
  if (api) {
    if (FORBIDDEN_SCOPE_NAME.test(api[1])) return false
    const guid = /^api:\/\/([^/]+)\//i.exec(scope)?.[1].toLowerCase() ?? ''
    return !MICROSOFT_APP_IDS.has(guid)
  }
  const https = ENTRA_HTTPS_SCOPE.exec(scope)
  if (!https) return false
  const host = https[1].toLowerCase()
  if (/^[0-9.]+$/.test(host) || MICROSOFT_OWNED_HOST.test(host)) return false
  return !FORBIDDEN_SCOPE_NAME.test(https[5])
}

const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu'])
/** Approximate registrable domain (no public-suffix list): last two labels, three under a short second-level label. */
function registrableDomain(host: string): string {
  const labels = host.toLowerCase().split('.')
  const n = labels[labels.length - 1].length === 2 && SECOND_LEVEL.has(labels[labels.length - 2]) ? 3 : 2
  return labels.slice(-n).join('.')
}

/**
 * Binds an `https://<host>/<name>` Entra scope to the allowlisted server: the scope host must equal the server host or
 * share its registrable domain. `api://<guid>/` scopes carry no host and are accepted here only because the admin
 * lists them for that server explicitly. Anything that is not a valid resource scope is refused.
 */
export function entraScopeBoundToServer(scope: string, serverUrl: string): boolean {
  if (!isEntraResourceScope(scope)) return false
  if (scope.toLowerCase().startsWith('api://')) return true
  let serverHost: string
  try {
    serverHost = new URL(serverUrl).hostname.toLowerCase()
  } catch {
    return false
  }
  const scopeHost = new URL(scope).hostname.toLowerCase()
  if (!serverHost || serverHost.endsWith('.') || /^[0-9.]+$|:/.test(serverHost)) return false
  return scopeHost === serverHost || registrableDomain(scopeHost) === registrableDomain(serverHost)
}

export const CustomMcpAuthSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }).strict(),
  z.object({ type: z.literal('bearer') }).strict(),
  z
    .object({
      type: z.literal('entra'),
      scope: z.string().refine(isEntraResourceScope, 'invalid entra scope')
    })
    .strict(),
  z.object({ type: z.literal('header'), headerName: z.string().regex(/^X-[A-Za-z0-9-]{1,40}$/) }).strict()
])
export type CustomMcpAuth = z.infer<typeof CustomMcpAuthSchema>

export const CustomMcpTransportSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('https'), url: z.string().min(1).max(2048) }).strict(),
  z
    .object({
      kind: z.literal('stdio'),
      executable: z.string().min(1).max(1024),
      args: z.array(z.string().max(512)).max(32).default([]),
      env: z.record(z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/), z.string().max(512)).default({})
    })
    .strict()
])
export type CustomMcpTransport = z.infer<typeof CustomMcpTransportSchema>

export const CustomMcpDraftPayloadSchema = z
  .object({
    label: z.string().trim().min(1).max(60),
    transport: CustomMcpTransportSchema,
    auth: CustomMcpAuthSchema,
    /** Written once through mcpSecrets; never returned. */
    secret: z.string().max(4096).optional()
  })
  .strict()
export type CustomMcpDraftPayload = z.infer<typeof CustomMcpDraftPayloadSchema>

export const CustomMcpDraftFromCatalogPayloadSchema = z
  .object({
    key: z.string().regex(/^[a-f0-9]{24}$/),
    auth: CustomMcpAuthSchema.optional(),
    secret: z.string().max(4096).optional()
  })
  .strict()
export type CustomMcpDraftFromCatalogPayload = z.infer<typeof CustomMcpDraftFromCatalogPayloadSchema>

export const CustomMcpIdPayloadSchema = z.object({ id: CustomMcpIdSchema }).strict()

export const CustomMcpRequestEnablePayloadSchema = z
  .object({ id: CustomMcpIdSchema, allowedTools: z.array(ToolNameSchema).max(CUSTOM_MCP_MAX_TOOLS).optional() })
  .strict()
export type CustomMcpRequestEnablePayload = z.infer<typeof CustomMcpRequestEnablePayloadSchema>

export const CustomMcpSetResearchToolsPayloadSchema = z
  .object({ id: CustomMcpIdSchema, tools: z.array(ToolNameSchema).max(CUSTOM_MCP_MAX_TOOLS) })
  .strict()
export type CustomMcpSetResearchToolsPayload = z.infer<typeof CustomMcpSetResearchToolsPayloadSchema>

export interface CustomMcpToolView {
  name: string
  /** Plain text only; the renderer must never render it as HTML. */
  description: string
  effect: 'read' | 'create'
  allowed: boolean
  /** The owner's "Use for Ask" opt-in; main only ever stores it for read tools. */
  research: boolean
  /** Main's verdict: the tool is read-only and takes exactly one query argument, so "Use for Ask" can be accepted. */
  researchable: boolean
}

/** What Settings may show for one admitted server. No path, hash, arguments, env, URL path, query or scope. */
export interface CustomMcpCatalogEntry {
  key: string
  label: string
  transport: 'https' | 'stdio'
  /** URL host, or the literal `This device` for a pinned stdio server. */
  target: string
  catalogId?: string
  auth: 'none' | 'entra' | 'choose'
  /** The person already has this server in their list. */
  added?: true
}

/** What Settings asks for before it offers servers: the approved ones, and the rule against a person's own, if any. */
export interface CustomMcpCatalog {
  entries: CustomMcpCatalogEntry[]
  ownServersRule?: string
}

export interface CustomMcpView {
  id: string
  label: string
  /** Set when this registration was drafted from an admin catalog entry. */
  catalogId?: string
  transport: 'https' | 'stdio'
  /** Host only for https; never path, query or credentials. */
  target: string
  authType: CustomMcpAuth['type']
  hasSecret: boolean
  state: CustomMcpState
  health: 'unknown' | 'healthy' | 'failing'
  tools: CustomMcpToolView[]
  lastError?: CustomMcpRefusal
  rule?: string
}

export type CustomMcpResponse<T extends object = object> =
  | ({ ok: true } & T)
  /**
   * `status: 'expired'` = the owner's Microsoft sign-in must be renewed (entra bearer); a closed word, never text.
   * `serverId` = the row that a failed first check left in the list.
   */
  | { ok: false; error: CustomMcpRefusal; rule?: string; status?: 'expired'; serverId?: string }
