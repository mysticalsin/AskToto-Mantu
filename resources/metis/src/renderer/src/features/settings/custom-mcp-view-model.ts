import type { CustomMcpDraftPayload, CustomMcpRefusal, CustomMcpResponse, CustomMcpView } from '@shared/custom-mcp'

/**
 * Pure view model for the custom MCP Settings section. It holds only what main already returns in `CustomMcpView`
 * (which has `hasSecret`, never a secret). A draft's secret exists only inside the payload built for one IPC call.
 * Every decision (policy, effect class, confirm card) stays in main; this file only presents it honestly.
 */

export type ChipTone = 'ok' | 'warn' | 'bad' | 'neutral'
export interface StatusChip {
  label: string
  tone: ChipTone
  /** The organisation rule for a policy block; a closed identifier, never server text. */
  detail?: string
}

export function statusChip(v: CustomMcpView): StatusChip {
  switch (v.state) {
    case 'enabled':
      return v.health === 'failing' ? { label: 'Degraded', tone: 'warn' } : { label: 'On', tone: 'ok' }
    case 'degraded':
      return { label: 'Degraded', tone: 'warn' }
    case 'policy_blocked':
      return {
        label: 'Blocked by your organisation',
        tone: 'bad',
        ...(v.rule ? { detail: v.rule } : {})
      }
    case 'stale_catalog':
      return { label: 'Tool list changed', tone: 'warn' }
    case 'disabled':
      return { label: 'Off', tone: 'neutral' }
    case 'probing':
      return { label: 'Checking…', tone: 'neutral' }
    case 'draft':
    case 'review':
      return { label: 'Needs review', tone: 'warn' }
  }
}

export interface ToolRow {
  name: string
  /** Plain text only: render as a text node, never as HTML or markdown. */
  description: string
  effect: 'read' | 'create'
  allowed: boolean
  /** True only for an enabled, allowed read tool: the only kind that can be opted in to Ask. */
  canUseForAsk: boolean
  useForAsk: boolean
}

export interface ServerRow {
  id: string
  label: string
  target: string
  transport: 'https' | 'stdio'
  /** stdio is only ever configured by organisation policy; the UI offers no editor for it. */
  policyManaged: boolean
  authType: CustomMcpView['authType']
  hasSecret: boolean
  chip: StatusChip
  lastError?: CustomMcpRefusal
  tools: ToolRow[]
}

const MAX_DESCRIPTION = 400
// Control characters, zero-width and bidi overrides: a server could use them to disguise text.
const UNSAFE_TEXT = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u202a-\\u202e\\u2066-\\u2069]', 'g')

function plainText(raw: string): string {
  const clean = raw.replace(UNSAFE_TEXT, '')
  return clean.length > MAX_DESCRIPTION ? `${clean.slice(0, MAX_DESCRIPTION - 1)}…` : clean
}

export function toServerRow(v: CustomMcpView): ServerRow {
  const on = v.state === 'enabled'
  return {
    id: v.id,
    label: v.label,
    target: v.target,
    transport: v.transport,
    policyManaged: v.transport === 'stdio',
    authType: v.authType,
    hasSecret: v.hasSecret,
    chip: statusChip(v),
    ...(v.lastError ? { lastError: v.lastError } : {}),
    tools: v.tools.map((t) => {
      const canUseForAsk = on && t.allowed && t.effect === 'read' && t.researchable
      return {
        name: t.name,
        description: plainText(t.description),
        effect: t.effect,
        allowed: t.allowed,
        canUseForAsk,
        useForAsk: t.effect === 'read' && t.research
      }
    })
  }
}

export interface ServerActions {
  enable: boolean
  disable: boolean
  refresh: boolean
  remove: boolean
}

export function serverActions(v: CustomMcpView): ServerActions {
  switch (v.state) {
    case 'draft':
    case 'review':
    case 'disabled':
    case 'stale_catalog':
      return { enable: true, disable: false, refresh: true, remove: true }
    case 'enabled':
    case 'degraded':
      return { enable: false, disable: true, refresh: true, remove: true }
    case 'probing':
    case 'policy_blocked':
      return { enable: false, disable: false, refresh: false, remove: true }
  }
}

const CUSTOM_MCP_INTRO =
  'Research sources you add yourself. Nothing is used until you look at what the server can do and turn it on. Your organisation can block a server.'

/** The Servers you add notice. With no server, it does not say a question is already sent. */
export function customMcpSectionDesc(serverCount: number): string {
  if (serverCount === 0) return `${CUSTOM_MCP_INTRO} Nothing is sent until you add a server.`
  return `${CUSTOM_MCP_INTRO} Only the question you type is sent.`
}

/**
 * What "Use for Ask" sends, said before the owner ticks it: data leaves the device, to this server, on every typed Ask.
 * Null when the row has no tool that can take the opt-in.
 */
export function researchDisclosure(row: ServerRow): string | null {
  if (!row.tools.some((t) => t.canUseForAsk)) return null
  const where = row.transport === 'stdio' ? `the local program "${row.label}"` : `${row.label} (${row.target})`
  return `Use for Ask sends the question you type in Ask (secrets removed) to ${where} each time you ask. Your meetings and transcripts are never sent.`
}

/** The full "Use for Ask" list to send after one toggle; main still re-validates every name. */
export function toggleResearchTool(row: ServerRow, name: string, on: boolean): string[] {
  return row.tools.filter((t) => (t.name === name ? on && t.canUseForAsk : t.useForAsk)).map((t) => t.name)
}

export interface HttpsDraftInput {
  label: string
  url: string
  auth: 'none' | 'bearer'
  secret: string
}

export function buildHttpsDraft(
  input: HttpsDraftInput
): { ok: true; payload: CustomMcpDraftPayload } | { ok: false; message: string } {
  const label = input.label.trim()
  if (!label) return { ok: false, message: 'Give the server a name.' }
  let url: URL
  try {
    url = new URL(input.url.trim())
  } catch {
    return { ok: false, message: 'Enter a full https:// address.' }
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    return { ok: false, message: 'Only https:// addresses without a username or password are accepted.' }
  }
  if (input.auth === 'bearer' && !input.secret) return { ok: false, message: 'Paste the token.' }
  return {
    ok: true,
    payload: {
      label,
      transport: { kind: 'https', url: input.url.trim() },
      auth: { type: input.auth },
      ...(input.auth === 'bearer' ? { secret: input.secret } : {})
    }
  }
}

/** Shown on the add-a-server form. The form accepts a web address. A local program is not added here. */
export const LOCAL_PROGRAM_FORM_NOTE =
  'Add a web address here. A program on this computer is not added from this form.'

type Failure = Extract<CustomMcpResponse, { ok: false }>

const ERROR_COPY: Record<CustomMcpRefusal, string> = {
  auth_required: 'This server needs a token that works.',
  invalid_input: 'Check the name and the address.',
  not_found: 'This server no longer exists.',
  policy_blocked: 'Blocked by your organisation.',
  endpoint_refused: 'This address is not allowed.',
  too_many_servers: 'You have reached the maximum number of servers.',
  probe_failed: 'Could not reach the server.',
  schema_invalid: 'The server did not say what it can do.',
  review_required: 'Look at what the server can do before turning it on.',
  review_expired: 'That look expired. Try again.',
  catalog_changed: 'What the server can do changed. Look again.',
  tool_not_allowed: 'That action cannot be used this way.',
  not_approved: 'Not approved.',
  call_failed: 'The server call failed.',
  effect_uncertain: 'The request may have been sent. Check before trying again.',
  response_too_large: 'The server response was too large.',
  tls_inspection:
    'A certificate check failed, which is typical of a company network that inspects traffic. Ask IT about the proxy certificate.'
}

/** Fixed copy per closed refusal code. Server text and secrets never reach this string. */
export function describeError(r: Failure): string {
  if (r.status === 'expired') return 'Your Microsoft sign-in expired. Sign in again, then retry.'
  const base = ERROR_COPY[r.error] ?? 'Something went wrong.'
  return r.error === 'policy_blocked' && r.rule ? `${base} (rule: ${r.rule})` : base
}
