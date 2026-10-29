import type { EntraTokenSource } from './entra-auth'

/**
 * The default Entra token source when the host wires none: it mints nothing and every call is `interaction_required`
 * (review_required in the service). The session-account source is built by the m365 feature
 * (`createSessionEntraTokenSource`) and passed in by the owner-session wiring, so custom MCP never imports m365.
 */
export const closedEntraTokenSource: EntraTokenSource = {
  token: async () => ({ ok: false, kind: 'interaction_required' })
}
