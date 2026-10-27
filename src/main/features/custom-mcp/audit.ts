import type { AuditSink } from '../../logger'

/**
 * Content-free audit for custom MCP. Tool output, arguments, secrets, URLs and server metadata are untrusted or
 * private, so this module is the only door to the hash chain: a fixed allowlist of keys, each with a closed shape.
 * Anything else a caller passes is dropped, never logged.
 */

export type CustomMcpAuditEvent = 'custom_mcp.call' | 'custom_mcp.registry' | 'connector.refused'

export interface CustomMcpAuditFields {
  serverId?: string
  tool?: string
  effect?: string
  outcome?: string
  refusal?: string
  reqBytes?: number
  respBytes?: number
  durationMs?: number
  transport?: string
}

export type CustomMcpAuditSink = (event: CustomMcpAuditEvent, fields: CustomMcpAuditFields) => void

/** Refusals that happen before anything is sent: policy, approval, validation. Everything else that is not ok is a failure. */
const REFUSAL_LIKE: ReadonlySet<string> = new Set([
  'policy_blocked',
  'tool_not_allowed',
  'not_approved',
  'review_required',
  'review_expired',
  'auth_required',
  'endpoint_refused',
  'not_found',
  'invalid_input',
  'catalog_changed'
])

/** `uncertain` = an approved write that may have executed; `refused` = nothing was sent; `failed` = a real failure. */
export const auditOutcome = (error: string | null): 'ok' | 'uncertain' | 'refused' | 'failed' =>
  error === null ? 'ok' : error === 'effect_uncertain' ? 'uncertain' : REFUSAL_LIKE.has(error) ? 'refused' : 'failed'

const SERVER_ID = /^cmcp-[a-f0-9]{24}$/
const TOOL_NAME = /^[A-Za-z0-9_.:-]{1,64}$/
const WORD = /^[a-z_]{1,32}$/
const TRANSPORTS: ReadonlySet<string> = new Set(['https', 'stdio'])
const MAX_COUNT = 2 ** 40

const word = (v: unknown): string | undefined => (typeof v === 'string' && WORD.test(v) ? v : undefined)
const count = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_COUNT ? Math.round(v) : undefined

/** Keep only the allowlisted keys whose values have the expected closed shape. */
export function projectCustomMcpAudit(raw: Readonly<Record<string, unknown>>): CustomMcpAuditFields {
  const out: CustomMcpAuditFields = {}
  const set = <K extends keyof CustomMcpAuditFields>(k: K, v: CustomMcpAuditFields[K] | undefined): void => {
    if (v !== undefined) out[k] = v
  }
  set('serverId', typeof raw.serverId === 'string' && SERVER_ID.test(raw.serverId) ? raw.serverId : undefined)
  set('tool', typeof raw.tool === 'string' && TOOL_NAME.test(raw.tool) ? raw.tool : undefined)
  set('effect', word(raw.effect))
  set('outcome', word(raw.outcome))
  set('refusal', word(raw.refusal))
  set('reqBytes', count(raw.reqBytes))
  set('respBytes', count(raw.respBytes))
  set('durationMs', count(raw.durationMs))
  set('transport', typeof raw.transport === 'string' && TRANSPORTS.has(raw.transport) ? raw.transport : undefined)
  return out
}

/** Adapts the typed hash-chain sink: every event is projected before it is written, and a failure never escapes. */
export function auditSink(sink: AuditSink): CustomMcpAuditSink {
  return (event, fields) => {
    try {
      sink(event, { ...projectCustomMcpAudit(fields as Readonly<Record<string, unknown>>) })
    } catch {
      /* audit is best effort */
    }
  }
}
