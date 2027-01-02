import { z } from 'zod'

/** One lifetime for a proposal everywhere (the runtime and CommandControl). Expiry always cancels; it never confirms. */
export const COMMAND_PROPOSAL_TTL_MS = 12_000
/** With assistive technology on, reading the card and finding its buttons takes longer. */
export const COMMAND_PROPOSAL_TTL_ASSISTIVE_MS = 30_000

export const METIS_COMMAND_RISKS = ['read', 'reversible', 'create', 'send', 'type', 'delete'] as const
export type MetisCommandRisk = (typeof METIS_COMMAND_RISKS)[number]

/**
 * What the confirmation card says. Main builds it from a per-action template and the exact request arguments, never
 * from the transcript. `argument` is the person's own text and is quoted verbatim; `detail` is a fixed sentence.
 */
export type MetisCommandPreview = {
  title: string
  argument?: string
  detail?: string
  /** A verb for the default button ("Create", "Open"), never "OK" or "Confirm". */
  confirmLabel: string
}

/**
 * Renderer-safe command state. It intentionally excludes transcript text and action request data.
 * `argsHash` is the SHA-256 of the exact request the proposal authorizes: the renderer echoes it back on
 * confirmation, so approval is bound to the request and not only to the nonce (ActionGuard, G04). `preview` is
 * the exact consequence main allowlisted for that request; a proposal without one is never published.
 */
export type MetisCommandState =
  | { proposalId: null }
  | {
      proposalId: string
      nonce: string
      argsHash: string
      expiresAt: number
      revision: number
      actionId: string
      risk: MetisCommandRisk
      preview: MetisCommandPreview
      appIconKey?: string
    }

/** Why a command could not start. Honest copy, delivered instead of a card that cannot succeed. */
export const METIS_COMMAND_NOTICE_CODES = [
  'signed_out',
  'meeting_recording',
  'app_missing',
  'automation_denied',
  'accessibility_needed',
  'check_failed',
  'teams_notice'
] as const
export type MetisCommandNoticeCode = (typeof METIS_COMMAND_NOTICE_CODES)[number]
export const METIS_COMMAND_SETTINGS_KINDS = ['automation', 'accessibility'] as const

export const MetisCommandNoticeSchema = z
  .object({
    code: z.enum(METIS_COMMAND_NOTICE_CODES),
    copy: z.string().min(1).max(400),
    settingsKind: z.enum(METIS_COMMAND_SETTINGS_KINDS).optional(),
    /** The line stays until dismissed. */
    sticky: z.boolean().optional(),
    /** Takes back the waiting line with this code: what it asked for is over. */
    withdrawn: z.boolean().optional(),
    /** Meetings whose Teams chat the person may choose to tell; a button each. */
    offers: z.array(z.string().min(1).max(80)).max(3).optional()
  })
  .strict()
export type MetisCommandNotice = z.infer<typeof MetisCommandNoticeSchema>

export const MetisCommandRecoveryNoticeSchema = z
  .object({ taskId: z.string().min(1).max(200), actionId: z.string().max(100), copy: z.string().min(1).max(400) })
  .strict()
export type MetisCommandRecoveryNotice = z.infer<typeof MetisCommandRecoveryNoticeSchema>

/** Channels for the confirmation card's extras. They live here, not in the shared ipc.ts, which is at its size cap. */
export const COMMAND_CONFIRM_IPC = {
  notice: 'metis-command:notice',
  recoveryNotices: 'metis-command:recovery-notices',
  postTeamsNotice: 'metis-command:post-teams-notice'
} as const

export const MetisCommandConfirmationSchema = z
  .object({
    proposalId: z.string().regex(/^[a-f0-9]{32}$/),
    nonce: z.string().regex(/^[a-f0-9]{64}$/),
    argsHash: z.string().regex(/^[a-f0-9]{64}$/)
  })
  .strict()
export type MetisCommandConfirmation = z.infer<typeof MetisCommandConfirmationSchema>

/**
 * A confirmation may also ask that the approval cover more than this one action (G31): `task` or `conversation`.
 * Omitted means one action only. Main supplies the task and conversation ids and decides whether the action's
 * class may be granted at all; the renderer names a scope, never an id.
 */
export const MetisCommandGrantScopeSchema = z.enum(['task', 'conversation'])
export const MetisCommandApprovalSchema = MetisCommandConfirmationSchema.extend({
  grantScope: MetisCommandGrantScopeSchema.optional()
}).strict()
export type MetisCommandApproval = z.infer<typeof MetisCommandApprovalSchema>

/** Cancelling authorizes nothing, so the opaque id and nonce are enough. */
export const MetisCommandCancellationSchema = MetisCommandConfirmationSchema.omit({ argsHash: true })
export type MetisCommandCancellation = z.infer<typeof MetisCommandCancellationSchema>
