/**
 * Maps Entra / MSAL failures to a closed set of kinds. Only the numeric AADSTS
 * code is kept; raw error text (which can carry tokens, UPNs, trace ids) never is.
 */

export type EntraErrorKind =
  | 'needs_admin_consent'
  | 'user_declined'
  | 'mfa_required'
  | 'blocked_by_conditional_access'
  | 'app_not_in_tenant'
  | 'expired'
  | 'transient'

export interface EntraErrorClass {
  kind: EntraErrorKind
  /** Numeric AADSTS code only, or null. */
  code: string | null
}

const BY_CODE: Record<string, EntraErrorKind> = {
  '65001': 'needs_admin_consent',
  '90094': 'needs_admin_consent',
  '65004': 'user_declined',
  '50076': 'mfa_required',
  '50079': 'mfa_required',
  '53000': 'blocked_by_conditional_access',
  '53001': 'blocked_by_conditional_access',
  '53003': 'blocked_by_conditional_access',
  '700016': 'app_not_in_tenant',
  '700082': 'expired',
  '50173': 'expired'
}

function collectText(input: unknown): string {
  if (typeof input === 'string') return input
  if (input instanceof Error) {
    const o = input as Error & { errorCode?: unknown; errorMessage?: unknown }
    return [o.message, o.errorCode, o.errorMessage].filter((v) => typeof v === 'string').join(' ')
  }
  if (input && typeof input === 'object') {
    const o = input as Record<string, unknown>
    return ['errorCode', 'errorMessage', 'error', 'error_description', 'message', 'subError']
      .map((k) => o[k])
      .filter((v) => typeof v === 'string')
      .join(' ')
  }
  return ''
}

export function classifyEntraError(input: unknown): EntraErrorClass {
  const text = collectText(input)
  for (const m of text.matchAll(/AADSTS(\d+)(?!\d)/g)) {
    const kind = BY_CODE[m[1]]
    if (kind) return { kind, code: m[1] }
  }
  const any = /AADSTS(\d+)(?!\d)/.exec(text)
  if (/(^|[^a-z_])invalid_grant([^a-z_]|$)/i.test(text)) return { kind: 'expired', code: any?.[1] ?? null }
  return { kind: 'transient', code: any?.[1] ?? null }
}
