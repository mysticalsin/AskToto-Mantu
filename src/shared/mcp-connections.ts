import { z } from 'zod'
import { PIPEDREAM_APP_SLUG_RE, PIPEDREAM_MAX_APPS } from './pipedream-apps'

// Data connections saved from Settings, Brain. One builtin id per kind. A custom server uses `c-` plus 16 hex
// characters so the id can be a filename and cannot walk out of the profile folder.
export const BUILTIN_MCP_KINDS = ['bidstack', 'odoo', 'hubspot', 'spotlight-ref', 'pipedream'] as const
export const McpConnectionKindSchema = z.enum([...BUILTIN_MCP_KINDS, 'custom'])
export type McpConnectionKind = z.infer<typeof McpConnectionKindSchema>
export const CUSTOM_MCP_CONNECTION_ID = /^c-[a-f0-9]{16}$/

export const McpConnectionIdSchema = z
  .string()
  .refine(
    (id) => (BUILTIN_MCP_KINDS as readonly string[]).includes(id) || CUSTOM_MCP_CONNECTION_ID.test(id),
    'Unknown MCP connection id.'
  )

export const McpConnectionSchema = z
  .object({
    // v1 constraint: exactly one connection per kind, so id === kind. Kept as its own field (not derived)
    // because the id is what secrets/IPC key off — a future multi-workspace case (two Plane workspaces)
    // changes id generation without touching every call site that reads `kind`.
    // TYPED as the kind enum, not a free string: the id is interpolated into mcpSecrets.ts's
    // `key-mcp-<id>.bin`, so letting an arbitrary string reach it is a path-traversal primitive. Widening
    // this later is a deliberate change that must keep that filename safe (mcpSecrets.ts enforces it at
    // runtime too, for any caller that bypasses these types).
    id: McpConnectionIdSchema,
    kind: McpConnectionKindSchema,
    // Display name used in UI copy and classifyError() messages — replaces the hardcoded "Polo Pre-Sales"
    // string literal in mcpClient.ts. Defaults to a per-kind label (e.g. "Plane") but is user-editable.
    label: z.string().min(1).max(60),
    endpointUrl: z.string().default(''),
    connected: z.boolean().default(false),
    tools: z.array(z.string()).default([]),
    // Transport-level extra headers beyond `Authorization: Bearer <key>` — Plane's hosted PAT endpoint
    // requires `X-Workspace-slug` alongside the bearer token. Generic (not `planeWorkspaceSlug`) because
    // it's a mechanical transport concern, not a Plane-specific business field, and BidStack already
    // proves the "zero extra headers" case — two real shapes justify the generalization.
    extraHeaders: z.record(z.string(), z.string()).default({}),
    /** Unix ms of the last successful connect. Absent until then. */
    lastSyncAt: z.number().int().nonnegative().optional(),
    /** Header name for a custom token. The token itself stays in the keystore. */
    authHeaderName: z
      .string()
      .regex(/^[A-Za-z][A-Za-z0-9-]{0,39}$/)
      .optional(),
    odooDatabase: z.string().max(120).optional(),
    odooLogin: z.string().max(120).optional(),
    /** Confirmed local program. Stored only. Nothing in this schema starts it. */
    commandArgv: z.array(z.string().max(200)).max(32).optional(),
    /** Selected Pipedream app slugs for push routing and Review tool prioritization. */
    pipedreamApps: z.array(z.string().regex(PIPEDREAM_APP_SLUG_RE)).max(PIPEDREAM_MAX_APPS).optional()
  })
  .superRefine((conn, ctx) => {
    const builtin = (BUILTIN_MCP_KINDS as readonly string[]).includes(conn.kind)
    if (builtin && conn.id !== conn.kind) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'This connection id has to match its kind.' })
    }
    if (conn.kind === 'custom' && !CUSTOM_MCP_CONNECTION_ID.test(conn.id)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Unknown MCP connection id.' })
    }
  })
export type McpConnection = z.infer<typeof McpConnectionSchema>

// ─── MCP connections (CRM push + "Book next steps") ────────────────────────
// Generalized from the single BidStack-only mcpCrm:* IPC channels. `connectionId` identifies WHICH
// mcpConnections entry a call targets (id === kind in v1 — see McpConnectionSchema); main looks the
// connection up in settings.mcpConnections rather than trusting an endpoint/key the renderer hands it,
// same defense-in-depth as the old single-connection handlers.

// Test and Save know the named connections only. A server of a person's own has its own way in, which asks the
// company's rule first (main/ipc/brain-connectors.ts).
export const McpTestConnectionPayloadSchema = z.object({
  connectionId: McpConnectionIdSchema.refine((id) => !CUSTOM_MCP_CONNECTION_ID.test(id), 'Unknown MCP connection id.'),
  endpointUrl: z.string().min(1, 'Enter the MCP endpoint URL.'),
  apiKey: z.string().min(1, 'Enter the API key.'),
  extraHeaders: z.record(z.string(), z.string()).default({})
})
export type McpTestConnectionPayload = z.infer<typeof McpTestConnectionPayloadSchema>

export const McpSaveConnectionPayloadSchema = McpTestConnectionPayloadSchema.extend({
  label: z.string().min(1, 'Name this connection.').max(60),
  pipedreamApps: z.array(z.string().regex(PIPEDREAM_APP_SLUG_RE)).max(PIPEDREAM_MAX_APPS).optional()
})
export type McpSaveConnectionPayload = z.infer<typeof McpSaveConnectionPayloadSchema>

// connectionId is the KIND enum, never a free string: main feeds it straight into
// mcpSecrets.ts's `key-mcp-<id>.bin` path, so an unconstrained value ('../../secret-key') would let a
// compromised renderer rmSync an arbitrary .bin — including secret-key.bin, the AES file key that every
// stored provider credential is encrypted under. mcpSecrets.ts rejects such an id on its own too; this
// is the outer half of that pair. v1 keeps id === kind (see McpConnectionSchema).
export const McpDisconnectPayloadSchema = z.object({
  connectionId: McpConnectionIdSchema,
  /** Takes the row off the list as well. Only a server of a person's own can go; a named connection keeps its row. */
  remove: z.boolean().optional()
})
export type McpDisconnectPayload = z.infer<typeof McpDisconnectPayloadSchema>

/** The saved rows after Disconnect, for main and for the page. */
export function afterDisconnect(rows: readonly McpConnection[], done: McpDisconnectPayload): McpConnection[] {
  return rows
    .filter((row) => row.id !== done.connectionId || row.kind !== 'custom' || !done.remove)
    .map((row) => (row.id === done.connectionId ? { ...row, connected: false, tools: [] } : row))
}

// Push args are always a small, flat object built by Review.tsx (title/date/summary strings, or a task
// title/description) — bound the shape so a tampered/buggy caller can't hand the MCP tool call an
// unbounded or deeply-nested payload.
const McpArgValueSchema = z.union([z.string().max(50_000), z.number(), z.boolean(), z.null()])
export const McpPushPayloadSchema = z.object({
  connectionId: McpConnectionIdSchema,
  toolName: z.string().min(1, 'Choose an MCP tool to push to.'),
  args: z
    .record(z.string(), McpArgValueSchema)
    .refine((a) => Object.keys(a).length <= 20, { message: 'Too many fields in the push payload.' }),
  /** Basename of the saved meeting markdown — main re-reads frontmatter for confidential (never trust UI alone). */
  meetingFile: z.string().min(1).max(260).optional()
})
export type McpPushPayload = z.infer<typeof McpPushPayloadSchema>

export const PipedreamConnectAppPayloadSchema = z.object({
  appSlug: z.string().min(2, 'Choose a valid Pipedream app.').max(40)
})
export type PipedreamConnectAppPayload = z.infer<typeof PipedreamConnectAppPayloadSchema>

export const PipedreamOpenAccountPayloadSchema = z.object({
  appSlug: z.string().min(2).max(40).optional()
})
export type PipedreamOpenAccountPayload = z.infer<typeof PipedreamOpenAccountPayloadSchema>

export const PipedreamDisconnectAppPayloadSchema = z.object({
  appSlug: z.string().min(2, 'Choose a valid Pipedream app.').max(40)
})
export type PipedreamDisconnectAppPayload = z.infer<typeof PipedreamDisconnectAppPayloadSchema>

export interface PipedreamConnectAppResult {
  ok: boolean
  connection?: McpConnection
  tools?: string[]
  openedUrl?: string
  error?: string
}

export interface PipedreamOpenAccountResult {
  ok: boolean
  openedUrl?: string
  error?: string
}

export interface PipedreamDisconnectAppResult {
  ok: boolean
  connection?: McpConnection
  error?: string
}
