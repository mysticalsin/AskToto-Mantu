import {
  COMPANY_BRAIN_CATALOG_ID,
  CUSTOM_MCP_MAX_ASK_TOOLS,
  type CustomMcpCatalogEntry,
  type CustomMcpDraftFromCatalogPayload,
  type CustomMcpDraftPayload,
  type CustomMcpRefusal,
  type CustomMcpResponse,
  type CustomMcpView
} from '@shared/custom-mcp'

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
  /** The company's knowledge server: while it is on, Ask sends it each typed question, so there is no tick to offer. */
  askedWithoutTick: boolean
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
  const knowledge = v.catalogId === COMPANY_BRAIN_CATALOG_ID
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
    askedWithoutTick: knowledge && v.tools.some((t) => t.effect === 'read' && t.researchable),
    tools: v.tools.map((t) => {
      const canUseForAsk = on && !knowledge && t.allowed && t.effect === 'read' && t.researchable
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

/** A list entry the panel can render. Anything else is refused so a bad row cannot blank the section. */
export function showableServer(value: unknown): value is CustomMcpView {
  try {
    const row = toServerRow(value as CustomMcpView)
    return typeof row.chip?.tone === 'string'
  } catch {
    return false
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

/**
 * Review and turn on, in one press. When nothing is there to review (switched off, the rules changed, or the last check
 * was too long ago), the server is checked again first. What it turns on is always what the confirm card shows.
 */
export async function reviewAndTurnOn(
  api: Pick<typeof window.toto.customMcp, 'requestEnable' | 'refresh'>,
  id: string
): Promise<CustomMcpResponse> {
  const asked = await api.requestEnable(id)
  if (asked.ok || (asked.error !== 'review_required' && asked.error !== 'review_expired')) return asked
  const checked = await api.refresh(id)
  return checked.ok ? api.requestEnable(id) : checked
}

/**
 * What "Use for Ask" sends, said before the owner ticks it: data leaves the device, to this server, on every typed Ask.
 * The company's knowledge server gets the question without a tick, and its row says that instead.
 * Null when the row has no tool that can be asked.
 */
export function researchDisclosure(row: ServerRow): string | null {
  const where = row.transport === 'stdio' ? `the local program "${row.label}"` : `${row.label} (${row.target})`
  if (row.askedWithoutTick)
    return `While it is on, ${where} gets each question you type in Ask (secrets removed). Your meetings and transcripts are never sent.`
  if (!row.tools.some((t) => t.canUseForAsk)) return null
  return `Use for Ask sends the question you type in Ask (secrets removed) to ${where} each time you ask. Your meetings and transcripts are never sent.`
}

/** The full "Use for Ask" list to send after one toggle; main still re-validates every name. */
export function toggleResearchTool(row: ServerRow, name: string, on: boolean): string[] {
  return row.tools.filter((t) => (t.name === name ? on && t.canUseForAsk : t.useForAsk)).map((t) => t.name)
}

/** The line under the name of a server the company approved. */
export const approvedLine = (entry: CustomMcpCatalogEntry): string =>
  `${entry.transport === 'stdio' ? 'Local program' : entry.target} \u00b7 approved by your organisation`

/** The call behind Connect on an approved server. A token goes along only where the company left the sign-in open. */
export function approvedDraft(entry: CustomMcpCatalogEntry, token: string): CustomMcpDraftFromCatalogPayload {
  if (entry.auth !== 'choose') return { key: entry.key }
  const secret = token.trim()
  return secret ? { key: entry.key, auth: { type: 'bearer' }, secret } : { key: entry.key, auth: { type: 'none' } }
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
  if (input.auth === 'bearer' && !input.secret) return { ok: false, message: 'Enter the access token.' }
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

type Failure = Extract<CustomMcpResponse, { ok: false }>

const ERROR_COPY: Record<CustomMcpRefusal, string> = {
  auth_required: 'This server needs a valid credential.',
  invalid_input: 'That input was not accepted.',
  not_found: 'This server no longer exists.',
  policy_blocked: 'Blocked by your organisation.',
  endpoint_refused: 'This address is not allowed.',
  too_many_servers: 'You have reached the maximum number of servers.',
  too_many_tools: `Ask uses at most ${CUSTOM_MCP_MAX_ASK_TOOLS} tools. Untick one first.`,
  probe_failed: 'Could not reach the server.',
  schema_invalid: 'The server returned a tool list that could not be used.',
  review_required: 'Review the tools before turning this on.',
  review_expired: 'The review expired. Try again.',
  catalog_changed: 'The tool list changed. Review it again.',
  tool_not_allowed: 'That tool cannot be used this way.',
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
