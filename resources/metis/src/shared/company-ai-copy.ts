// The two sentences the seat shows when the company AI route cannot answer, and the mapping from an
// Operator reply to them. Pure: no imports from main, so a Settings banner can reuse the same copy.
import type { ProviderId } from './providers'

export const COMPANY_AI_OFFLINE =
  'Company AI is offline. Your transcript and notes are saved; try again when you are back online.'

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

/**
 * Maps an Operator ask failure to seat copy, or null when the existing message should stand.
 * A thrown fetch and gateway statuses mean the route is unreachable; a spent meter is its own state.
 */
export function operatorAskFailureCopy(f: { status: number | null; body?: unknown; thrown?: boolean }): string | null {
  if (f.thrown || f.status === 502 || f.status === 503 || f.status === 504) return COMPANY_AI_OFFLINE
  if (f.status === 429 && f.body && typeof f.body === 'object') {
    const body = f.body as { error?: unknown; meter?: { resetAt?: unknown } | null }
    if (body.error === 'meter_exhausted') {
      const resetAt = body.meter?.resetAt
      return companyAiAllowanceUsed(typeof resetAt === 'number' ? resetAt : null)
    }
  }
  return null
}

/**
 * Providers a failover walk must not try after the company hop failed. Stub for the seam: skips nothing yet.
 */
export function companyFailureSkips(
  _message: string,
  _funded: readonly string[],
  _ownKey: (provider: ProviderId) => string
): ProviderId[] {
  return []
}
