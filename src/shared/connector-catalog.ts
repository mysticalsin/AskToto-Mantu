import { z } from 'zod'
import type { ConnectorEffectClass } from './connector-effects'

/**
 * Connector catalog (G60, CAP-30). One typed, versioned list of the operations Métis really performs against a
 * connected account. An entry exists only when main registers a handler for it (the contract test pins both
 * directions), so nothing here is advertised without being implemented.
 *
 * MCP connections (bidstack, clickup, plane) are not listed: their tools are declared by the remote server at
 * connect time and governed by G63/G64, so a static entry would be a guess. They keep their own path.
 */

/** Connector kinds that have fixed, built-in operations. */
export const CONNECTOR_KINDS = ['outlook', 'apple_calendar', 'odoo', 'github', 'slack', 'gitlab'] as const
export type ConnectorKind = (typeof CONNECTOR_KINDS)[number]

/** Kinds the executor can run. `custom-mcp` (G63) is registered by the owner at runtime, so it is not in CONNECTOR_KINDS. */
export type ExecutorConnectorKind = ConnectorKind | 'custom-mcp'

/** What an operation does to the account. Everything except `read` must pass the ActionGuard. */
export const CONNECTOR_EFFECTS = ['read', 'create', 'send', 'modify', 'delete'] as const
export type ConnectorEffect = (typeof CONNECTOR_EFFECTS)[number]

export function isWriteEffect(effect: ConnectorEffect): boolean {
  return effect !== 'read'
}

/** Main derives owner- and tenant-scoped opaque references; multiple refs may exist for one connector kind. */
export type AccountRef = string & { readonly __brand: 'ConnectorAccountRef' }

export interface ConnectorOperation {
  opId: string
  kind: ExecutorConnectorKind
  effect: ConnectorEffect
  /** G64: what the call does to the outside world; requiresConfirm decides whether a card is needed. */
  effectClass: ConnectorEffectClass
  /** One line for confirm cards and logs. */
  summary: string
  /** Provider scopes the account must hold for this call. */
  scopes: readonly string[]
  input: z.ZodType
  output: z.ZodType
}

const OutlookDraftInput = z.object({
  subject: z.string().max(200).default(''),
  body: z.string().max(20_000).default('')
})
const OutlookEventInput = z.object({
  subject: z.string().max(200).default(''),
  body: z.string().max(20_000).default(''),
  startIso: z.string().max(40).optional(),
  endIso: z.string().max(40).optional()
})
/** Apple Calendar needs both times: EventKit would otherwise pick its own, and the readback has nothing to compare. */
const AppleEventInput = z.object({
  subject: z.string().max(200).default(''),
  body: z.string().max(20_000).default(''),
  startIso: z.string().max(40),
  endIso: z.string().max(40)
})
const GitlabUserInput = z.object({
  baseUrl: z.string().min(1).max(2_000),
  token: z.string().min(1).max(500)
})
/** A username is returned only when GitLab's current-user call included one. */
const GitlabUserOutput = z.object({ username: z.string().min(1) })
const SlackAuthInput = z.object({
  token: z.string().min(1).max(500)
})
/** A workspace name is returned only when auth.test answered ok with a team. */
const SlackAuthOutput = z.object({ team: z.string().min(1) })
const GithubConnectInput = z.object({
  token: z.string().min(1).max(500)
})
/** Tool names come from the server's tools/list result, never from a local stand-in. */
const GithubConnectOutput = z.object({ tools: z.array(z.string()) })
const OdooSessionInput = z.object({
  baseUrl: z.string().min(1).max(2_000),
  db: z.string().min(1).max(200),
  login: z.string().min(1).max(200),
  password: z.string().min(1).max(200)
})
/** A session is returned only when authenticate included a real numeric uid. */
const OdooSessionOutput = z.object({ uid: z.number().int().positive() })
const CreatedId = z.object({ id: z.string().min(1) })
/** A created event is returned only after the provider has read it back as requested (G65). */
const CreatedEvent = z.object({
  id: z.string().min(1),
  verified: z.literal(true),
  startIso: z.string(),
  endIso: z.string()
})
const CalendarTodayInput = z.object({ tz: z.string().max(64).default('UTC') })
const CalendarTodayOutput = z.object({ events: z.array(z.object({ subject: z.string() }).passthrough()) })

export const CONNECTOR_CATALOG: readonly ConnectorOperation[] = Object.freeze([
  {
    opId: 'outlook.calendar.today',
    kind: 'outlook',
    effect: 'read',
    effectClass: 'read',
    summary: "Read today's calendar events",
    scopes: ['Calendars.Read'],
    input: CalendarTodayInput,
    output: CalendarTodayOutput
  },
  {
    opId: 'outlook.draft.create',
    kind: 'outlook',
    effect: 'create',
    effectClass: 'reversible_write',
    summary: 'Create a mail draft (never sent)',
    scopes: ['Mail.ReadWrite'],
    input: OutlookDraftInput,
    output: CreatedId
  },
  {
    opId: 'outlook.event.create',
    kind: 'outlook',
    effect: 'create',
    effectClass: 'reversible_write',
    summary: 'Create a calendar event with no attendees (no invitations)',
    scopes: ['Calendars.ReadWrite'],
    input: OutlookEventInput,
    output: CreatedEvent
  },
  {
    opId: 'apple.calendar.event.create',
    kind: 'apple_calendar',
    effect: 'create',
    // Reversible: the owner can delete the event in Calendar. Still a write, so it waits for the confirm card.
    effectClass: 'reversible_write',
    summary: 'Create an Apple Calendar event on this Mac with no attendees (no invitations)',
    // Not a provider scope: the OS permission the helper must hold. It is checked in the handler at dispatch time.
    scopes: ['EventKit.FullAccess'],
    input: AppleEventInput,
    output: CreatedEvent
  },
  {
    opId: 'odoo.session.authenticate',
    kind: 'odoo',
    effect: 'read',
    effectClass: 'read',
    summary: 'Authenticate an Odoo JSON-RPC session',
    scopes: ['jsonrpc'],
    input: OdooSessionInput,
    output: OdooSessionOutput
  },
  {
    opId: 'github.mcp.connect',
    kind: 'github',
    effect: 'read',
    effectClass: 'read',
    summary: 'Connect to the GitHub MCP server and list its tools',
    scopes: ['read:user'],
    input: GithubConnectInput,
    output: GithubConnectOutput
  },
  {
    opId: 'slack.auth.test',
    kind: 'slack',
    effect: 'read',
    effectClass: 'read',
    summary: 'Verify a Slack bot token with auth.test',
    scopes: ['auth.test'],
    input: SlackAuthInput,
    output: SlackAuthOutput
  },
  {
    opId: 'gitlab.user.current',
    kind: 'gitlab',
    effect: 'read',
    effectClass: 'read',
    summary: 'Read the current GitLab user',
    scopes: ['read_user'],
    input: GitlabUserInput,
    output: GitlabUserOutput
  }
])

/**
 * Monotonic. Bump it whenever the catalog changes in any way a plan could depend on (an op added, removed, or its
 * effect, scopes or input shape changed). `CONNECTOR_CATALOG_DIGEST` is pinned by a test so a change without a
 * bump fails CI.
 */
export const CONNECTOR_CATALOG_REVISION = 8

/** Stable description of the parts of an operation a plan depends on. */
export function describeOperation(op: ConnectorOperation): string {
  const shape = (schema: z.ZodType): string =>
    schema instanceof z.ZodObject
      ? Object.keys(schema.shape as Record<string, unknown>)
          .sort()
          .join(',')
      : '*'
  return [
    op.opId,
    op.kind,
    op.effect,
    op.effectClass,
    [...op.scopes].sort().join(','),
    shape(op.input),
    shape(op.output)
  ].join('|')
}

export function catalogFingerprint(ops: readonly ConnectorOperation[]): string {
  return ops.map(describeOperation).sort().join('\n')
}

export type ConnectorRefusalReason =
  | 'op_unknown'
  | 'catalog_changed'
  | 'input_invalid'
  | 'account_unavailable'
  /** More than one account could run it and no trusted signal picked one (G62). Nothing ran. */
  | 'account_ambiguous'
  | 'account_not_ready'
  | 'grant_stale'
  | 'not_approved'
  | 'handler_failed'
  | 'output_invalid'
  | 'os_permission_missing'
  | 'effect_uncertain'
  /** A recipient in the arguments is not in the trusted set main resolved (G64). Nothing ran. */
  | 'recipient_unverified'
  /** The owner declined, or the confirm card expired or was revoked (G64). Nothing ran. */
  | 'confirm_declined'

/**
 * Which rule chose the account (G62). A closed set of labels: never an email, a tenant id or an account ref, so it is
 * safe in audit metadata.
 */
export const ACCOUNT_RESOLUTION_RULES = [
  'explicit_owner_choice',
  'source_item_account',
  'only_account',
  'only_executable_account',
  'single_healthy_account'
] as const
export type AccountResolutionRule = (typeof ACCOUNT_RESOLUTION_RULES)[number]

/** Where a result came from. Carried on every successful and failed call. */
export interface ConnectorProvenance {
  connectorKind: ExecutorConnectorKind
  accountRef: AccountRef
  /** Which rule chose `accountRef`. */
  accountRule: AccountResolutionRule
  opId: string
  revision: number
}

/** The ActionGuard evidence for a write: bound to the exact arguments, observed from the handler. */
export interface ConnectorWriteReceipt {
  argsHash: string
  idempotencyKey: string
  observation: string
}

export interface ConnectorAccountChoiceOption {
  accountRef: AccountRef
  label: string
  maskedHint?: string
  health: 'connecting' | 'healthy' | 'degraded' | 'needs_reauth' | 'disconnected'
  /** Ready for this operation's effect right now (G61 readiness). Unready accounts are shown, never pickable. */
  selectable: boolean
  /** `sign_in`: connected, but not the identity the connector will actually use right now. */
  reason?: 'sign_in'
}

export type ConnectorResult =
  | { ok: true; output: unknown; provenance: ConnectorProvenance; receipt?: ConnectorWriteReceipt }
  | {
      ok: false
      reason: ConnectorRefusalReason
      message: string
      provenance?: ConnectorProvenance
      /** The provider reported a missing consent (maps to the existing "grant permission" UI). */
      needsConsent?: boolean
      error?: string
      /** With `account_ambiguous`: the accounts the owner can choose between (renderer-safe fields only). */
      choices?: ConnectorAccountChoiceOption[]
      /** Operating-system permission status behind `os_permission_missing`. */
      permission?: string
    }
