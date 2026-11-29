import { z } from 'zod'

/** MCP hub catalog id. Not a bearer MCP kind: index.ts must not treat this as a remote MCP server. */
export const ODOO_CONNECTION_ID = 'odoo'
export const ODOO_CATALOG_REVISION = 1

export const ODOO_MCP_IPC = {
  catalog: 'odoo-mcp:catalog',
  status: 'odoo-mcp:status',
  test: 'odoo-mcp:test',
  connect: 'odoo-mcp:connect',
  disconnect: 'odoo-mcp:disconnect',
  call: 'odoo-mcp:call'
} as const

const FieldName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/)
const ModelName = z.string().regex(/^[a-z][a-z0-9_.]{0,63}$/)
const Scalar = z.union([z.string().max(2_000), z.number().finite(), z.boolean(), z.null()])

export const OdooConnectPayloadSchema = z
  .object({
    baseUrl: z.string().min(1).max(2_000),
    database: z.string().min(1).max(200),
    login: z.string().min(1).max(200),
    credential: z.string().min(1).max(2_000)
  })
  .strict()

export const OdooCallPayloadSchema = z
  .object({
    opId: z.string().min(1).max(80),
    args: z.unknown().optional()
  })
  .strict()

export const OdooObjectArgsSchema = z
  .object({
    model: ModelName,
    domain: z.array(z.unknown()).max(20).optional(),
    fields: z.array(FieldName).max(40).optional(),
    ids: z.array(z.number().int().positive()).max(50).optional(),
    values: z.record(FieldName, Scalar).optional(),
    limit: z.number().int().min(1).max(80).optional()
  })
  .strict()

export type OdooConnectInput = z.infer<typeof OdooConnectPayloadSchema>
export type OdooCallInput = z.infer<typeof OdooCallPayloadSchema>
export type OdooObjectArgs = z.infer<typeof OdooObjectArgsSchema>

export interface OdooHubOperation {
  opId: string
  effect: 'read' | 'write'
  effectClass: 'read' | 'irreversible_write'
  summary: string
}

export const ODOO_HUB_OPERATIONS: readonly OdooHubOperation[] = Object.freeze([
  { opId: 'odoo.common.version', effect: 'read', effectClass: 'read', summary: 'Read the Odoo server version' },
  { opId: 'odoo.common.authenticate', effect: 'read', effectClass: 'read', summary: 'Check the saved Odoo sign-in' },
  { opId: 'odoo.object.search_read', effect: 'read', effectClass: 'read', summary: 'Read Odoo records' },
  { opId: 'odoo.object.read', effect: 'read', effectClass: 'read', summary: 'Read Odoo records by id' },
  { opId: 'odoo.object.search_count', effect: 'read', effectClass: 'read', summary: 'Count Odoo records' },
  { opId: 'odoo.object.fields_get', effect: 'read', effectClass: 'read', summary: 'Read Odoo field names' },
  {
    opId: 'odoo.object.create',
    effect: 'write',
    effectClass: 'irreversible_write',
    summary: 'Create an Odoo record'
  },
  {
    opId: 'odoo.object.write',
    effect: 'write',
    effectClass: 'irreversible_write',
    summary: 'Change an Odoo record'
  },
  {
    opId: 'odoo.object.unlink',
    effect: 'write',
    effectClass: 'irreversible_write',
    summary: 'Delete Odoo records'
  }
])

/** Admin-listable, user-connectable hub tile. No host, path, or secret. */
export const ODOO_HUB_CATALOG = Object.freeze({
  id: ODOO_CONNECTION_ID,
  label: 'Odoo',
  transport: 'jsonrpc' as const,
  auth: 'credential' as const,
  adminListed: true as const,
  userConnectable: true as const,
  revision: ODOO_CATALOG_REVISION,
  operations: ODOO_HUB_OPERATIONS
})

export type OdooPublicStatus =
  | { connected: false }
  | { connected: true; host: string; database: string; login: string; uid: number }

export type OdooFailure = { ok: false; error: { code: string; message: string } }
