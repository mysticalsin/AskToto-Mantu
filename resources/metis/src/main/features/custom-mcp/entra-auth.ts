import { isEntraResourceScope, type CustomMcpAuth } from '@shared/custom-mcp'
import { scopeListed, type PolicyServer } from './policy'

/**
 * Entra delegated token as the bearer for an allowlisted remote MCP server (CAP-30). The token comes per call from the
 * m365 entra-client silent path (injected as `EntraTokenSource`; the session account only, never interactive). It lives
 * only in the request headers of that one call: it is never stored in the registry, a view, an audit line or an error.
 * Failures are closed words; no Entra text is carried.
 */
export type EntraTokenOutcome =
  | { ok: true; token: string }
  | { ok: false; kind: 'interaction_required' | 'expired' | 'needs_admin_consent' | 'transient' }

export interface EntraTokenSource {
  token(scope: string): Promise<EntraTokenOutcome>
}

export type EntraBearerResult =
  | { ok: true; headers: { Authorization: string } }
  | { ok: false; refusal: 'invalid_input' | 'review_required' | 'call_failed'; status?: 'expired' }

export interface EntraBearer {
  headers(scope: string): Promise<EntraBearerResult>
}

/**
 * `customMcp.scopeNotListed` unless the admin's entry for this canonical URL names the registration's entra scope
 * (an entry with no scopes list names none: default deny). Non-entra auth is not scope-gated.
 */
export const entraScopeRule = (auth: CustomMcpAuth, entry: PolicyServer | null): string | null =>
  auth.type !== 'entra' || scopeListed(entry, auth.scope) ? null : 'customMcp.scopeNotListed'

export function createEntraBearer(source: EntraTokenSource): EntraBearer {
  return {
    async headers(scope) {
      // Never ask Entra for a scope outside the delegated-resource shape (.default, Graph, a bare name).
      if (!isEntraResourceScope(scope)) return { ok: false, refusal: 'invalid_input' }
      let outcome: EntraTokenOutcome
      try {
        outcome = await source.token(scope)
      } catch {
        return { ok: false, refusal: 'call_failed' }
      }
      if (outcome.ok) {
        return outcome.token
          ? { ok: true, headers: { Authorization: `Bearer ${outcome.token}` } }
          : { ok: false, refusal: 'call_failed' }
      }
      if (outcome.kind === 'interaction_required' || outcome.kind === 'expired') {
        return { ok: false, refusal: 'review_required', status: 'expired' }
      }
      if (outcome.kind === 'needs_admin_consent') return { ok: false, refusal: 'review_required' }
      return { ok: false, refusal: 'call_failed' }
    }
  }
}
