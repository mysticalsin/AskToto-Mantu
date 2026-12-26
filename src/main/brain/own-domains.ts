import { emailDomain } from '@shared/call-type'

/** The slice of the auth status this needs. The address is read here only to take its domain and is never returned. */
export interface OwnDomainSource {
  email?: string
  /** The organisation's configured sign-in domain (admin or managed config). */
  domain?: string
}

const DOMAIN = /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/

/**
 * Domains that count as "us" when classifying a meeting: the org's configured domain and the domain of the signed-in
 * account. Lower case, de-duplicated, domains only. The e-mail address itself is neither returned nor stored.
 */
export function deriveOwnDomains(source: OwnDomainSource): string[] {
  const out = new Set<string>()
  const rawConfigured = source.domain ?? ''
  // Handles single domain ("mantu.com"), comma-separated list ("mantu.com, amaris.com"),
  // and authStatus()'s display label ("mantu.com or @amaris.com").
  for (const part of rawConfigured.split(/,|\s+or\s+/i)) {
    const candidate = part.trim().replace(/^@/, '').toLowerCase()
    if (DOMAIN.test(candidate)) out.add(candidate)
  }
  const fromAccount = source.email ? emailDomain(source.email) : null
  if (fromAccount) out.add(fromAccount)
  return [...out]
}
