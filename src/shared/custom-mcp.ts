import { z } from 'zod'

/**
 * Custom MCP (G63): owner-registered MCP servers over https (or, behind an admin policy, stdio).
 * Types and IPC contracts only; every decision (policy, effect, approval) is made in main.
 */

export const CUSTOM_MCP_ID = /^cmcp-[a-f0-9]{24}$/
export const CUSTOM_MCP_MAX_PER_SCOPE = 8
export const CUSTOM_MCP_MAX_TOOLS = 64

export const CUSTOM_MCP_IPC = {
  list: 'custom-mcp:list',
  draft: 'custom-mcp:draft',
  refresh: 'custom-mcp:refresh',
  /** Asks main to draw the enable card. Returns after the owner's decision; carries and returns no authorising id. */
  requestEnable: 'custom-mcp:request-enable',
  disable: 'custom-mcp:disable',
  remove: 'custom-mcp:remove',
  /** Owner opt-in "Use for Ask" for read tools. Main validates class and shape; the renderer decides nothing. */
  setResearchTools: 'custom-mcp:set-research-tools'
} as const

export const CUSTOM_MCP_REFUSALS = [
  'auth_required',
  'invalid_input',
  'not_found',
  'policy_blocked',
  'endpoint_refused',
  'too_many_servers',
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
/** First-party Microsoft token audiences: a Graph or sign-in token is never sent to a third-party MCP server. */
const MICROSOFT_FIRST_PARTY =
  /(^|\.)(microsoft\.com|microsoft\.us|microsoftonline\.com|microsoftonline\.us|office\.com|office365\.com|windows\.net|microsoftgraph\.com)$/i

/**
 * A delegated Entra scope for one remote MCP resource: `api://<guid>/<name>` or `https://<host>/<name>`. `.default`,
 * IP hosts, credentials, extra path segments and Microsoft first-party audiences (Graph) are refused.
 */
export function isEntraResourceScope(scope: unknown): scope is string {
  if (typeof scope !== 'string' || scope.length > 256) return false
  const api = ENTRA_API_SCOPE.exec(scope)
  if (api) return api[1].toLowerCase() !== '.default'
  const https = ENTRA_HTTPS_SCOPE.exec(scope)
  if (!https) return false
  const host = https[1]
  if (/^[0-9.]+$/.test(host) || MICROSOFT_FIRST_PARTY.test(host)) return false
  return https[5].toLowerCase() !== '.default'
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

export interface CustomMcpView {
  id: string
  label: string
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
  /** `status: 'expired'` = the owner's Microsoft sign-in must be renewed (entra bearer); a closed word, never text. */
  | { ok: false; error: CustomMcpRefusal; rule?: string; status?: 'expired' }
