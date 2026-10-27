// Small pure helpers split out of custom-mcp-service.ts unchanged so that file stays under the 800-line ratchet.
import type { ConnectorRefusalReason } from '@shared/connector-catalog'
import type { ConnectorConfirmDetail } from '@shared/connector-confirm'
import type { CustomMcpRefusal } from '@shared/custom-mcp'
import { customToolEffectClass } from './effect-class'
import type { EntraBearerResult } from './entra-auth'
import type { Registration } from './registry'

export type FailResponse = { ok: false; error: CustomMcpRefusal; rule?: string; status?: 'expired' }
/** Receives why an entra token could not be had (closed words only). */
export type EntraFailure = (f: Extract<EntraBearerResult, { ok: false }>) => void

export const REFUSAL_FOR: Partial<Record<ConnectorRefusalReason, CustomMcpRefusal>> = {
  catalog_changed: 'catalog_changed',
  input_invalid: 'invalid_input',
  not_approved: 'not_approved',
  grant_stale: 'policy_blocked',
  account_not_ready: 'review_required',
  account_unavailable: 'not_found',
  op_unknown: 'tool_not_allowed',
  effect_uncertain: 'effect_uncertain'
}

export const toolLine = (tool: Registration['tools'][number]): ConnectorConfirmDetail => {
  const cls = customToolEffectClass(tool)
  return {
    label: `Tool: ${tool.name}`,
    value:
      cls === 'read'
        ? 'Only reads.'
        : cls === 'send'
          ? 'Sends, and cannot be taken back.'
          : 'Changes things, and cannot be undone.'
  }
}
