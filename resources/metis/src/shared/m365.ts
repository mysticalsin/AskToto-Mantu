import { z } from 'zod'

/**
 * Microsoft 365 Settings contract (CAP-30). Types and IPC channels only: every decision (policy, scopes, consent)
 * is made in main. No token ever crosses this boundary and the status view carries scope NAMES only. The one exception
 * is `m365:admin-consent-url`: its URL contains the tenant id and client id. They are identifiers, not secrets.
 */

export const M365_IPC = {
  status: 'm365:status',
  connect: 'm365:connect',
  disconnect: 'm365:disconnect',
  adminConsentUrl: 'm365:admin-consent-url'
} as const

export const M365_STATUSES = [
  'not_configured',
  'not_connected',
  'needs_admin_consent',
  'blocked_by_policy',
  'expired',
  'connected'
] as const
export type M365StatusName = (typeof M365_STATUSES)[number]

export const M365_VIEW_ERRORS = [
  'needs_admin_consent',
  'user_declined',
  'mfa_required',
  'blocked_by_conditional_access',
  'app_not_in_tenant',
  'expired',
  'transient',
  'scope_refused',
  'busy',
  'timeout',
  'cancelled',
  'account_mismatch',
  'disconnect_failed'
] as const
export type M365ViewError = (typeof M365_VIEW_ERRORS)[number]

export interface M365StatusViewDto {
  status: M365StatusName
  grantedScopes: string[]
  error?: M365ViewError
  /** A Connect is waiting for the browser step in main; Connect answers busy until it ends. */
  connecting?: boolean
}

/** Three sources only. SharePoint is never offered (owner decision (c)): the payload is strict, so it is refused. */
export const M365ConnectPayloadSchema = z
  .object({
    sources: z
      .object({ mail: z.boolean().optional(), calendar: z.boolean().optional(), files: z.boolean().optional() })
      .strict()
  })
  .strict()
export type M365ConnectPayload = z.infer<typeof M365ConnectPayloadSchema>

export const M365_REFUSALS = ['auth_required', 'invalid_input', 'unavailable', 'failed'] as const
export type M365Refusal = (typeof M365_REFUSALS)[number]
export type M365Failure = { ok: false; error: M365Refusal }
export type M365ViewResponse = { ok: true; view: M365StatusViewDto } | M365Failure
export type M365UrlResponse = { ok: true; url: string } | M365Failure
