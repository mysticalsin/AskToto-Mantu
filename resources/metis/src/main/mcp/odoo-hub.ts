import { writeArgsHash } from '../features/connectors/connector-executor'
import {
  ODOO_CATALOG_REVISION,
  ODOO_CONNECTION_ID,
  ODOO_HUB_CATALOG,
  OdooConnectPayloadSchema,
  OdooObjectArgsSchema,
  type OdooConnectInput,
  type OdooFailure,
  type OdooHubOperation,
  type OdooObjectArgs,
  type OdooPublicStatus
} from '@shared/odoo-mcp'
import { odooAuthenticate, odooJsonRpc, type OdooRpcDeps, type OdooRpcResult } from './odoo-jsonrpc'

export interface OdooSecretStore {
  get(id: string): string | null
  set(id: string, value: string): void
  clear(id: string): boolean
}

export interface OdooConfirmRequest {
  ownerWebContentsId: number
  opId: string
  argsHash: string
  summary: string
  details: { label: string; value: string }[]
}

export interface OdooHubDeps extends OdooRpcDeps {
  secrets: OdooSecretStore
  confirm: (request: OdooConfirmRequest) => Promise<{ confirmed: boolean; argsHash: string }>
  audit?: (event: 'mcp.connected' | 'mcp.disconnected', detail: Record<string, string | number | boolean>) => void
}

interface StoredOdoo {
  v: 1
  baseUrl: string
  database: string
  login: string
  credential: string
  uid: number
}

const OPS = new Map(ODOO_HUB_CATALOG.operations.map((op) => [op.opId, op]))

const OBJECT_METHOD: Record<string, string> = {
  'odoo.object.search_read': 'search_read',
  'odoo.object.read': 'read',
  'odoo.object.search_count': 'search_count',
  'odoo.object.fields_get': 'fields_get',
  'odoo.object.create': 'create',
  'odoo.object.write': 'write',
  'odoo.object.unlink': 'unlink'
}

function failure(code: string, message: string): OdooFailure {
  return { ok: false, error: { code, message } }
}

function cleanConnect(input: OdooConnectInput): OdooConnectInput {
  return {
    baseUrl: input.baseUrl.trim(),
    database: input.database.trim(),
    login: input.login.trim(),
    credential: input.credential.trim()
  }
}

function parseStored(raw: string | null): StoredOdoo | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<StoredOdoo>
    if (value.v !== 1) return null
    if (typeof value.baseUrl !== 'string' || value.baseUrl.trim() === '') return null
    if (typeof value.database !== 'string' || value.database.trim() === '') return null
    if (typeof value.login !== 'string' || value.login.trim() === '') return null
    if (typeof value.credential !== 'string' || value.credential === '') return null
    if (typeof value.uid !== 'number' || !Number.isSafeInteger(value.uid) || value.uid <= 0) return null
    return value as StoredOdoo
  } catch {
    return null
  }
}

function statusOf(stored: StoredOdoo): OdooPublicStatus {
  let host = ''
  try {
    host = new URL(stored.baseUrl).hostname
  } catch {
    return { connected: false }
  }
  if (!host) return { connected: false }
  const shown = (value: string): string => (value === stored.credential ? '' : value)
  return {
    connected: true,
    host: shown(host),
    database: shown(stored.database),
    login: shown(stored.login),
    uid: stored.uid
  }
}

function storeFailure(error: unknown, credential: string): OdooFailure {
  const message = error instanceof Error ? error.message : ''
  if (message && !message.includes(credential)) return failure('store-failed', message)
  return failure('store-failed', 'Could not store the Odoo credential.')
}

function revealsSecret(value: unknown, secret: string): boolean {
  if (!secret) return false
  if (typeof value === 'string') return value.includes(secret)
  if (Array.isArray(value)) return value.some((child) => revealsSecret(child, secret))
  if (value === null || typeof value !== 'object') return false
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return false
  const record = value as Record<string, unknown>
  return Object.keys(record).some((key) => key.includes(secret) || revealsSecret(record[key], secret))
}

function shownDetail(text: string, credential: string): string {
  if (!credential || !text.includes(credential)) return text
  return '[redacted]'
}

function scalarDetail(value: string | number | boolean | null, credential: string): string {
  if (typeof value === 'string') return shownDetail(value, credential)
  return String(value)
}

// Same ranges as isHidden in src/main/features/custom-mcp/arg-preview.ts. Kept local so main stays static.
function isHidden(cp: number): boolean {
  return (
    cp <= 0x1f ||
    (cp >= 0x7f && cp <= 0x9f) ||
    (cp >= 0x200b && cp <= 0x200f) ||
    (cp >= 0x2028 && cp <= 0x202e) ||
    (cp >= 0x2060 && cp <= 0x2069) ||
    cp === 0xfeff
  )
}

function escapeHidden(text: string): string {
  let out = ''
  for (const char of text) {
    const cp = char.codePointAt(0) ?? 0
    out += isHidden(cp) ? `\\u{${cp.toString(16).toUpperCase().padStart(4, '0')}}` : char
  }
  return out
}

/** Redact, escape, then redact again so an escape sequence cannot spell the credential. */
function present(text: string, credential: string): string {
  return shownDetail(escapeHidden(shownDetail(text, credential)), credential)
}

const DETAIL_VALUE_MAX = 2000
const DETAIL_LABEL_MAX = 120
const DETAIL_ROW_MAX = 80

function escapedDetail(label: string, value: string, credential: string): { label: string; value: string } {
  return { label, value: present(value, credential) }
}

function cardFits(details: { label: string; value: string }[]): boolean {
  if (details.length > DETAIL_ROW_MAX) return false
  return details.every((row) => {
    const labelOk = row.label.length >= 1 && row.label.length <= DETAIL_LABEL_MAX
    return labelOk && row.value.length <= DETAIL_VALUE_MAX
  })
}

/**
 * Redact, then escape. A values line that fits stays one row. A longer line is one row per field.
 * Returns null when the card the confirm window would parse is still over its limits, including a create
 * whose per-field form is Operation, Model and 79 fields (81 rows).
 */
function writeDetails(
  summary: string,
  args: OdooObjectArgs,
  credential: string
): { label: string; value: string }[] | null {
  const details = [
    escapedDetail('Operation', summary, credential),
    escapedDetail('Model', args.model, credential)
  ]
  if (args.ids) details.push(escapedDetail('Ids', args.ids.join(', '), credential))
  if (args.values) {
    const entries = Object.entries(args.values)
    if (details.length + entries.length > DETAIL_ROW_MAX) return null
    const fields = entries.map(([key, value]) => escapedDetail(key, scalarDetail(value, credential), credential))
    const joined = shownDetail(fields.map((field) => `${field.label}=${field.value}`).join(', '), credential)
    if (joined.length <= DETAIL_VALUE_MAX) details.push({ label: 'Values', value: joined })
    else details.push(...fields)
  }
  return cardFits(details) ? details : null
}

function objectArgs(opId: string, raw: unknown): { ok: true; args: OdooObjectArgs } | OdooFailure {
  const parsed = OdooObjectArgsSchema.safeParse(raw ?? {})
  if (!parsed.success) return failure('invalid-input', 'That Odoo call could not be read.')
  const args = parsed.data
  if (args.domain && JSON.stringify(args.domain).length > 4_000) {
    return failure('invalid-input', 'That Odoo call could not be read.')
  }
  if (opId === 'odoo.object.create' && (!args.values || Object.keys(args.values).length === 0)) {
    return failure('invalid-input', 'That Odoo call could not be read.')
  }
  if (opId === 'odoo.object.write' && (!args.ids?.length || !args.values || Object.keys(args.values).length === 0)) {
    return failure('invalid-input', 'That Odoo call could not be read.')
  }
  if ((opId === 'odoo.object.unlink' || opId === 'odoo.object.read') && !args.ids?.length) {
    return failure('invalid-input', 'That Odoo call could not be read.')
  }
  return { ok: true, args }
}

function executeArgs(stored: StoredOdoo, method: string, args: OdooObjectArgs): unknown[] {
  const head = [stored.database, stored.uid, stored.credential, args.model, method]
  if (method === 'search_read') {
    return [...head, [args.domain ?? []], { ...(args.fields ? { fields: args.fields } : {}), limit: args.limit ?? 20 }]
  }
  if (method === 'read') {
    return [...head, [args.ids ?? []], ...(args.fields ? [{ fields: args.fields }] : [])]
  }
  if (method === 'search_count') return [...head, [args.domain ?? []]]
  if (method === 'fields_get') return [...head, [], { attributes: ['string', 'type'] }]
  if (method === 'create') return [...head, [args.values ?? {}]]
  if (method === 'write') return [...head, [args.ids ?? [], args.values ?? {}]]
  return [...head, [args.ids ?? []]]
}

export function createOdooHub(deps: OdooHubDeps) {
  const load = (): StoredOdoo | null => {
    try {
      return parseStored(deps.secrets.get(ODOO_CONNECTION_ID))
    } catch {
      return null
    }
  }

  const finish = (rpc: OdooRpcResult, secret: string): { ok: true; result: unknown } | OdooFailure => {
    if (!rpc.ok) return rpc
    if (revealsSecret(rpc.result, secret)) {
      return failure('redacted', 'The reply included the saved credential and was dropped.')
    }
    return { ok: true, result: rpc.result }
  }

  return {
    catalog: () => ODOO_HUB_CATALOG,

    status(): OdooPublicStatus {
      const stored = load()
      return stored ? statusOf(stored) : { connected: false }
    },

    async test(input: OdooConnectInput) {
      const parsed = OdooConnectPayloadSchema.safeParse(input)
      if (!parsed.success) return failure('invalid-input', 'That connection could not be read.')
      return odooAuthenticate(cleanConnect(parsed.data), deps)
    },

    async connect(input: OdooConnectInput) {
      const parsed = OdooConnectPayloadSchema.safeParse(input)
      if (!parsed.success) return failure('invalid-input', 'That connection could not be read.')
      const clean = cleanConnect(parsed.data)
      const authed = await odooAuthenticate(clean, deps)
      if (!authed.ok) return authed
      const stored: StoredOdoo = { v: 1, ...clean, uid: authed.uid }
      try {
        deps.secrets.set(ODOO_CONNECTION_ID, JSON.stringify(stored))
      } catch (error) {
        return storeFailure(error, clean.credential)
      }
      deps.audit?.('mcp.connected', { connectionId: 'odoo', tools: ODOO_HUB_CATALOG.operations.length })
      const status = statusOf(stored)
      if (!status.connected) return failure('bad-url', 'Only an https Odoo server URL can be used.')
      return { ok: true as const, status }
    },

    disconnect() {
      let removed = false
      try {
        removed = deps.secrets.clear(ODOO_CONNECTION_ID)
      } catch {
        removed = false
      }
      if (!removed) {
        return failure('secret-unclear', 'The stored Odoo credential could not be deleted.')
      }
      deps.audit?.('mcp.disconnected', { connectionId: 'odoo', keyFileRemoved: true })
      return { ok: true as const, status: { connected: false as const } }
    },

    async call(input: { opId: string; args?: unknown; ownerWebContentsId?: number }) {
      const op = OPS.get(input.opId)
      if (!op) return failure('unknown-op', 'That Odoo operation is not available.')
      const stored = load()
      if (!stored) return failure('not-connected', 'Odoo is not connected.')
      if (op.opId === 'odoo.common.version') {
        const rpc = await odooJsonRpc(stored.baseUrl, { service: 'common', method: 'version', args: [] }, deps)
        return finish(rpc, stored.credential)
      }
      if (op.opId === 'odoo.common.authenticate') {
        const authed = await odooAuthenticate(stored, deps)
        if (!authed.ok) return authed
        return { ok: true as const, result: { uid: authed.uid } }
      }
      return objectCall(deps, op, stored, input.args, input.ownerWebContentsId)
    }
  }
}

async function objectCall(
  deps: OdooHubDeps,
  op: OdooHubOperation,
  stored: StoredOdoo,
  raw: unknown,
  ownerWebContentsId: number | undefined
): Promise<{ ok: true; result: unknown } | OdooFailure> {
  const parsed = objectArgs(op.opId, raw)
  if (!parsed.ok) return parsed
  const method = OBJECT_METHOD[op.opId]
  if (!method) return failure('unknown-op', 'That Odoo operation is not available.')
  let session = stored
  if (op.effect === 'write') {
    if (typeof ownerWebContentsId !== 'number' || !Number.isInteger(ownerWebContentsId) || ownerWebContentsId <= 0) {
      return failure('invalid-input', 'That Odoo call could not be read.')
    }
    const argsHash = writeArgsHash(op.opId, ODOO_CATALOG_REVISION, parsed.args)
    const details = writeDetails(op.summary, parsed.args, stored.credential)
    if (!details) return failure('invalid-input', 'That Odoo call could not be read.')
    let outcome: { confirmed: boolean; argsHash: string }
    try {
      outcome = await deps.confirm({ ownerWebContentsId, opId: op.opId, argsHash, summary: op.summary, details })
    } catch {
      return failure('confirm-declined', 'The change was not confirmed.')
    }
    if (!outcome.confirmed || outcome.argsHash !== argsHash) {
      return failure('confirm-declined', 'The change was not confirmed.')
    }
    const fresh = (() => {
      try {
        return parseStored(deps.secrets.get(ODOO_CONNECTION_ID))
      } catch {
        return null
      }
    })()
    if (!fresh) return failure('not-connected', 'Odoo is not connected.')
    session = fresh
  }
  const rpc = await odooJsonRpc(
    session.baseUrl,
    { service: 'object', method: 'execute_kw', args: executeArgs(session, method, parsed.args) },
    deps
  )
  if (!rpc.ok) return rpc
  if (revealsSecret(rpc.result, session.credential)) {
    return failure('redacted', 'The reply included the saved credential and was dropped.')
  }
  return { ok: true, result: rpc.result }
}
