// Small pure helpers split out of custom-mcp-service.ts unchanged so that file stays under the 800-line ratchet.
import type { ConnectorRefusalReason } from '@shared/connector-catalog'
import type { ConnectorConfirmDetail } from '@shared/connector-confirm'
import { COMPANY_BRAIN_CATALOG_ID, type CustomMcpRefusal, type CustomMcpToolView } from '@shared/custom-mcp'
import { customToolEffectClass, researchQueryArg } from './effect-class'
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

/** Main's own verdict: read class, one query argument. */
const researchable = (tool: Registration['tools'][number]): boolean =>
  customToolEffectClass(tool) === 'read' && researchQueryArg(tool) !== null

/** The company's knowledge server gets typed questions without a tick, so the card that turns it on says so. */
export const knowledgeLine = (reg: Registration, chosen: Registration['tools']): ConnectorConfirmDetail[] =>
  reg.catalogId === COMPANY_BRAIN_CATALOG_ID && chosen.some(researchable)
    ? [
        {
          label: 'What it gets',
          value: 'Each question you type in Ask (secrets removed). Nothing from your meetings.'
        }
      ]
    : []

/** What the renderer may show of a registration's tools. */
export const toolViews = (reg: Registration): CustomMcpToolView[] =>
  reg.tools.map((t) => ({
    name: t.name,
    description: t.description,
    effect: t.effect,
    allowed: reg.allowedTools.includes(t.name),
    research: (reg.researchTools ?? []).includes(t.name),
    researchable: researchable(t)
  }))
