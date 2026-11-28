import { CUSTOM_MCP_REFUSALS, CUSTOM_MCP_ID, type CustomMcpRefusal } from '@shared/custom-mcp'

/**
 * Connect sheet steps. A result is applied only when its epoch is still current, so a Test that
 * finishes after Cancel cannot move the sheet. Refusal text is a closed word; server text is dropped.
 */

export type ConnectStep = 'form' | 'testing' | 'reviewed' | 'connecting' | 'connected' | 'failed'

export interface ConnectFlowState {
  step: ConnectStep
  epoch: number
  serverId: string | null
  refusal: CustomMcpRefusal | null
  rule: string | null
}

export type ConnectFlowEvent =
  | { type: 'begin-test' }
  | { type: 'test-ok'; epoch: number; serverId: string }
  | { type: 'test-fail'; epoch: number; refusal?: string; rule?: string }
  | { type: 'begin-connect' }
  | { type: 'confirm-declined'; epoch: number }
  | { type: 'connect-ok'; epoch: number }
  | { type: 'connect-fail'; epoch: number; refusal?: string; rule?: string }
  | { type: 'cancel' }
  | { type: 'reset' }

const REFUSALS = new Set<string>(CUSTOM_MCP_REFUSALS)
const RULE = /^customMcp\.[A-Za-z][A-Za-z0-9]{0,48}$/

export function initialConnectFlow(): ConnectFlowState {
  return { step: 'form', epoch: 0, serverId: null, refusal: null, rule: null }
}

export function canConnect(state: ConnectFlowState): boolean {
  return state.step === 'reviewed' && state.serverId !== null
}

export function closedRefusal(raw: string | undefined): CustomMcpRefusal {
  return raw !== undefined && REFUSALS.has(raw) ? (raw as CustomMcpRefusal) : 'call_failed'
}

export function closedRule(raw: string | undefined): string | null {
  return raw !== undefined && RULE.test(raw) ? raw : null
}

const QUIET: Record<CustomMcpRefusal, string> = {
  auth_required: 'This server needs a valid credential.',
  invalid_input: 'That input was not accepted.',
  not_found: 'This server no longer exists.',
  policy_blocked: 'Blocked by your organisation',
  endpoint_refused: 'This address is not allowed.',
  too_many_servers: 'You have reached the maximum number of servers.',
  probe_failed: 'Could not reach the server.',
  schema_invalid: 'The server returned a tool list that could not be used.',
  review_required: 'Review the tools before turning this on.',
  review_expired: 'The review expired. Try again.',
  catalog_changed: 'The tool list changed. Review it again.',
  tool_not_allowed: 'That tool cannot be used this way.',
  not_approved: 'Not approved.',
  call_failed: 'Something went wrong.',
  effect_uncertain: 'The request may have been sent. Check before trying again.',
  response_too_large: 'The server response was too large.',
  tls_inspection: 'A certificate check failed. Ask IT about the proxy certificate.'
}

/** User-facing status. Fixed sentences only; a rule id is never pasted into the sentence. */
export function refusalQuiet(refusal: CustomMcpRefusal, rule: string | null): string {
  if (rule === 'customMcp.serverNotListed' || rule === 'customMcp.notConfigured') {
    return "Not on your organisation's list"
  }
  return QUIET[refusal] ?? 'Something went wrong.'
}

export interface CatalogAuthForm {
  kind: '' | 'none' | 'bearer' | 'header'
  secret: string
  headerName: string
}

export type CatalogTestPayload =
  | { key: string }
  | { key: string; auth: { type: 'none' } }
  | { key: string; auth: { type: 'bearer' }; secret: string }
  | { key: string; auth: { type: 'header'; headerName: string }; secret: string }

const HEADER = /^X-[A-Za-z0-9-]{1,40}$/

/**
 * Payload for draftFromCatalog. `none` and `entra` send the key only.
 * Returns null until a `choose` tile has the credential it needs. Never adds a transport, URL or path.
 */
export function catalogTestPayload(
  auth: 'none' | 'entra' | 'choose',
  key: string,
  form: CatalogAuthForm
): CatalogTestPayload | null {
  if (!/^[a-f0-9]{24}$/.test(key)) return null
  if (auth === 'none' || auth === 'entra') return { key }
  if (form.kind === 'none') return { key, auth: { type: 'none' } }
  if (form.kind === 'bearer' && form.secret) return { key, auth: { type: 'bearer' }, secret: form.secret }
  if (form.kind === 'header' && HEADER.test(form.headerName) && form.secret) {
    return { key, auth: { type: 'header', headerName: form.headerName }, secret: form.secret }
  }
  return null
}

function cleared(state: ConnectFlowState): ConnectFlowState {
  return { step: 'form', epoch: state.epoch + 1, serverId: null, refusal: null, rule: null }
}

function current(state: ConnectFlowState, epoch: number, step: ConnectStep): boolean {
  return state.step === step && state.epoch === epoch
}

export function connectFlow(state: ConnectFlowState, event: ConnectFlowEvent): ConnectFlowState {
  switch (event.type) {
    case 'begin-test':
      if (state.step !== 'form' && state.step !== 'failed' && state.step !== 'reviewed') return state
      return { ...state, step: 'testing', refusal: null, rule: null }
    case 'test-ok': {
      if (!current(state, event.epoch, 'testing')) return state
      if (!CUSTOM_MCP_ID.test(event.serverId)) {
        return { ...state, step: 'failed', serverId: null, refusal: 'invalid_input', rule: null }
      }
      return { ...state, step: 'reviewed', serverId: event.serverId, refusal: null, rule: null }
    }
    case 'test-fail':
      if (!current(state, event.epoch, 'testing')) return state
      return {
        ...state,
        step: 'failed',
        serverId: null,
        refusal: closedRefusal(event.refusal),
        rule: closedRule(event.rule)
      }
    case 'begin-connect':
      if (!canConnect(state)) return state
      return { ...state, step: 'connecting', refusal: null, rule: null }
    case 'confirm-declined':
      if (!current(state, event.epoch, 'connecting')) return state
      return { ...state, step: 'reviewed', refusal: 'not_approved', rule: null }
    case 'connect-ok':
      if (!current(state, event.epoch, 'connecting')) return state
      return { ...state, step: 'connected', refusal: null, rule: null }
    case 'connect-fail':
      if (!current(state, event.epoch, 'connecting')) return state
      return {
        ...state,
        step: 'failed',
        refusal: closedRefusal(event.refusal),
        rule: closedRule(event.rule)
      }
    case 'cancel':
    case 'reset':
      return cleared(state)
    default:
      return state
  }
}
