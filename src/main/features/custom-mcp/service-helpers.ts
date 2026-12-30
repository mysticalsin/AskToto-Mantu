// Small pure helpers split out of custom-mcp-service.ts unchanged so that file stays under the 800-line ratchet.
import type { ConnectorRefusalReason } from '@shared/connector-catalog'
import type { ConnectorConfirmDetail } from '@shared/connector-confirm'
import {
  COMPANY_BRAIN_CATALOG_ID,
  type CustomMcpRefusal,
  type CustomMcpResponse,
  type CustomMcpToolView
} from '@shared/custom-mcp'
import { customToolEffectClass, researchQueryArg } from './effect-class'
import type { EntraBearerResult } from './entra-auth'
import { toolListed, type PolicyServer } from './policy'
import type { Registration } from './registry'

export type FailResponse = Extract<CustomMcpResponse, { ok: false }>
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

/** Does the company's entry allow this tool? A local process runs only the tools the admin names: no list means no tool. */
export const toolAllowed = (reg: Registration, entry: PolicyServer | null, tool: string): boolean =>
  entry !== null && (reg.transport.kind === 'https' || entry.tools !== null) && toolListed(entry, tool)

/** What the renderer may show of a registration's tools. `listed`: does the company allow this tool? */
export const toolViews = (reg: Registration, listed: (tool: string) => boolean): CustomMcpToolView[] =>
  reg.tools.map((t) => ({
    name: t.name,
    description: t.description,
    effect: t.effect,
    allowed: reg.allowedTools.includes(t.name),
    research: (reg.researchTools ?? []).includes(t.name),
    researchable: researchable(t) && listed(t.name)
  }))
