// The sentences the seat shows when the company AI route cannot answer, and the mapping from an
// Operator reply to them. Pure: no imports from main, so a Settings banner can reuse the same copy.
import { PROVIDERS, type ProviderId } from './providers'

export const COMPANY_AI_OFFLINE =
  'Company AI is offline. Your transcript and notes are saved; try again when you are back online.'

/** The seat has no company route at all (no Operator link, or no funded provider): retrying never helps. */
export const COMPANY_AI_NOT_SET_UP = 'Company AI is not set up for this seat. Ask your administrator.'

const ALLOWANCE_USED = "Today's company AI allowance is used."

/** `resetAt` is epoch ms. Without a usable one, only the first sentence: never invent a time. */
export function companyAiAllowanceUsed(resetAt: number | null): string {
  if (resetAt == null || !Number.isFinite(resetAt) || resetAt <= 0) return ALLOWANCE_USED
  const time = new Date(resetAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return `${ALLOWANCE_USED} It resets at ${time}.`
}

/**
 * Seat copy when the company hop (the Operator) reports a limit. The company app has no provider to add, so the
 * "add another provider" advice never applies: a sentence the route already produced stands, and any other limit
 * (a bare 429 rate_limited, a spent cap) reads as the allowance sentence.
 */
export function companyExhaustionCopy(message: string, resetAt: number | null): string {
  if (message === COMPANY_AI_OFFLINE || message.startsWith(ALLOWANCE_USED)) return message
  return companyAiAllowanceUsed(resetAt)
}

type OperatorFailureBody = { error?: unknown; meter?: { resetAt?: unknown } | null }

/**
 * Maps an Operator ask failure to seat copy, or null when the existing message should stand.
 * A thrown fetch and gateway statuses mean the route is unreachable; a spent meter is its own state.
 */
export function operatorAskFailureCopy(f: { status: number | null; body?: unknown; thrown?: boolean }): string | null {
  const body: OperatorFailureBody = f.body && typeof f.body === 'object' ? (f.body as OperatorFailureBody) : {}
  if (f.thrown) return COMPANY_AI_OFFLINE
  if (f.status === 502 || f.status === 503 || f.status === 504) {
    // Operator's own `{ ok: false, error }` reply is a fault only the admin can clear (a refused upstream key, a
    // locked vault): the network is fine, so its message stands. Only a gateway page or an empty body is "offline".
    return typeof body.error === 'string' ? null : COMPANY_AI_OFFLINE
  }
  if (f.status === 429 && body.error === 'meter_exhausted') {
    const resetAt = body.meter?.resetAt
    return companyAiAllowanceUsed(typeof resetAt === 'number' ? resetAt : null)
  }
  return null
}

/** True for a sentence the company route itself produced because it cannot answer. */
export const isCompanyAiUnavailableCopy = (message: string): boolean =>
  message === COMPANY_AI_OFFLINE || message === COMPANY_AI_NOT_SET_UP

/**
 * Providers a failover walk must not try after the company hop failed (offline or the allowance spent): every other
 * Operator-funded provider shares the same unreachable route or the same spent meter, so trying one only sends a
 * second request to the same place. A provider the seat holds its own key for stays reachable, and so does a CLI.
 */
export function companyFailureSkips(
  message: string,
  funded: readonly string[],
  ownKey: (provider: ProviderId) => string
): ProviderId[] {
  if (message !== COMPANY_AI_OFFLINE && !message.startsWith(ALLOWANCE_USED)) return []
  return funded.filter((p): p is ProviderId => p in PROVIDERS && !ownKey(p as ProviderId))
}
