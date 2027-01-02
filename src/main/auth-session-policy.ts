import { allowedDomainList, type AzureConfig } from './auth-config'
export { allowedDomainList }

export interface AuthSession {
  email: string
  name?: string
  domain: string
  tid: string
  at: number
}

export const MAX_SESSION_AGE_MS = 7 * 24 * 60 * 60 * 1000
/** A clock corrected by a few minutes is normal; a stamp this little ahead of it counts as now. */
const CLOCK_SKEW_TOLERANCE_MS = 10 * 60_000
/** Longest sign-in retry wait, also after the clock moves back. */
const MAX_SIGN_IN_WAIT_MS = 60_000

export function tenantMatches(tid: string, configuredTenantId: string): boolean {
  if (typeof tid !== 'string' || typeof configuredTenantId !== 'string') return false
  return tid.trim().toLowerCase() === configuredTenantId.trim().toLowerCase()
}

/** The allowed domain the address ends with (`@` plus the domain, lowercased), or null. */
export function matchAllowedDomain(email: string, allowedDomain: string): string | null {
  if (typeof email !== 'string') return null
  const address = email.toLowerCase()
  return allowedDomainList(allowedDomain).find((d) => address.endsWith(`@${d}`)) ?? null
}

export function emailOnAllowedDomain(email: string, allowedDomain: string): boolean {
  return matchAllowedDomain(email, allowedDomain) !== null
}

/** Display form without the first `@`, which callers prefix: `mantu.com or @amaris.com`. */
export function allowedDomainLabel(allowedDomain: string): string {
  return allowedDomainList(allowedDomain).join(' or @')
}

function sessionDomainAllowed(session: AuthSession, config: AzureConfig): boolean {
  return (
    typeof session.domain === 'string' && allowedDomainList(config.allowedDomain).includes(session.domain.toLowerCase())
  )
}

/** Sign-in claims are untrusted. A non-string name or tid becomes empty so the gate can reject and purge. */
export function signInIdentity(
  username: unknown,
  claims: { tid?: unknown; preferred_username?: unknown; email?: unknown }
): { email: string; tid: string } {
  const rawName = username || claims.preferred_username || claims.email || ''
  const email = typeof rawName === 'string' ? rawName.toLowerCase() : ''
  const tid = typeof claims.tid === 'string' ? claims.tid : ''
  return { email, tid }
}

export interface SelfServeResetFacts {
  hasSession: boolean
  enforced: boolean
  adminManaged: boolean
  sticky: boolean
  hasSelfServeFields: boolean
}

/** MQA-107: clear self-serve SSO only for a signed-out device that IT has not locked. */
export function selfServeResetAllowed(facts: SelfServeResetFacts): boolean {
  if (facts.hasSession || facts.enforced || facts.adminManaged || facts.sticky) return false
  return facts.hasSelfServeFields
}

export interface SsoBootstrapFacts {
  hasSession: boolean
  enforced: boolean
  sticky: boolean
}

/** MQA-066: Settings can store a tenant only while enforcement is on and nobody has signed in. */
export function ssoBootstrapDecision(facts: SsoBootstrapFacts): boolean {
  if (facts.hasSession || !facts.enforced) return false
  return !facts.sticky
}

/** Legacy session expiry preserves its original timestamp and tenant/domain rules. */
export function expiryReason(
  session: AuthSession,
  config: AzureConfig | null,
  maxAgeMs = MAX_SESSION_AGE_MS
): 'max_age' | 'domain' | 'tenant' | null {
  if (typeof session.at !== 'number' || Date.now() - session.at > maxAgeMs) return 'max_age'
  if (config && !sessionDomainAllowed(session, config)) return 'domain'
  if (config && (typeof session.tid !== 'string' || !tenantMatches(session.tid, config.tenantId))) return 'tenant'
  return null
}

/** Lease validation also rejects future/non-finite timestamps and uses its caller's captured clock. */
export function expiryReasonAt(
  session: AuthSession,
  config: AzureConfig | null,
  now: number,
  maxAgeMs = MAX_SESSION_AGE_MS
): 'max_age' | 'domain' | 'tenant' | null {
  const ahead = session.at - now > CLOCK_SKEW_TOLERANCE_MS
  if (!Number.isFinite(session.at) || ahead || now - session.at > maxAgeMs) return 'max_age'
  if (config && !sessionDomainAllowed(session, config)) return 'domain'
  if (config && (typeof session.tid !== 'string' || !tenantMatches(session.tid, config.tenantId))) return 'tenant'
  return null
}

/** Pure failure bucketing keeps raw MSAL errors out of audit records. */
export function coarseSignInFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/timed out/i.test(message)) return 'timeout'
  if (/No authorization code|error_description|access_denied/i.test(message)) return 'oauth_denied'
  if (/network|ENOTFOUND|ECONNREFUSED|ETIMEDOUT/i.test(message)) return 'network'
  return 'other'
}

export interface SignInBackoffState {
  readonly failures: number
  readonly blockedUntil: number
}

export const INITIAL_SIGN_IN_BACKOFF: SignInBackoffState = { failures: 0, blockedUntil: 0 }

export function signInBackoffRemaining(state: SignInBackoffState, now: number): number {
  return Math.min(MAX_SIGN_IN_WAIT_MS, Math.max(0, state.blockedUntil - now))
}

export function signInBackoffAfterFailure(state: SignInBackoffState, now: number): SignInBackoffState {
  const failures = state.failures + 1
  const delay = Math.min(MAX_SIGN_IN_WAIT_MS, 2_000 * 2 ** (failures - 1))
  return { failures, blockedUntil: now + delay }
}

export function resetSignInBackoff(): SignInBackoffState {
  return INITIAL_SIGN_IN_BACKOFF
}

/** Own consecutive sign-in failures without sharing mutable state between controllers. */
export function createSignInBackoffController() {
  let state = INITIAL_SIGN_IN_BACKOFF
  return {
    get failures(): number {
      return state.failures
    },
    remainingMs(now = Date.now()): number {
      return signInBackoffRemaining(state, now)
    },
    recordSignInFailure(now = Date.now()): void {
      state = signInBackoffAfterFailure(state, now)
    },
    recordSignInSuccess(): void {
      state = resetSignInBackoff()
    }
  }
}
