import { join } from 'node:path'
import { authStatus, readConfig } from '../../auth'
import { auditLog } from '../../logger'
import { createMsalEntraClient, type EntraClient } from './entra-client'
import { createGraphRead, type GraphRead } from './graph-read'
import { createM365Account, type M365Account } from './m365-account'
import { createM365StateStore, M365_STATE_FILE } from './m365-state-store'

// `createGraphRead` is deliberately NOT exported: the Graph token source is wired only inside bootstrapM365 below,
// so no other module can hand the reader an arbitrary token provider.
export { GRAPH_TOOLS } from './graph-read'
export type { GraphRead, GraphReadResult } from './graph-read'
export type { M365Account, M365Status, M365StatusView } from './m365-account'

export interface M365BootstrapDeps {
  /** Admin/org policy gate. Callers must default to deny (owner decision (a)). */
  policyAllows: () => boolean
  openExternal: (url: string) => Promise<void>
  userDataPath: () => string
  ownerSession: { onRevoked(listener: (ref: unknown, reason: string) => void): unknown }
  /** Test seams: production uses the MSAL client bound to the session account and the pinned Graph fetch. */
  entra?: EntraClient
  graph?: { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> }
}

/**
 * Production account and Graph reader: same MSAL app registration and cache as sign-in (auth.ts unchanged). The
 * reader's only token source is `EntraClient.graphToken`, bound to the signed-in session account.
 */
export function bootstrapM365(deps: M365BootstrapDeps): { account: M365Account; graphRead: GraphRead } {
  const client = deps.entra ?? createMsalEntraClient({ sessionEmail })
  const account = buildAccount(deps, client)
  const graphRead = createGraphRead({ getToken: (scope) => client.graphToken(scope), ...deps.graph })
  deps.ownerSession.onRevoked((_ref, reason) => {
    if (reason !== 'sign-out' && reason !== 'auth-changed') return
    void account.onSignedOut()
  })
  return { account, graphRead }
}

/** The signed-in Métis session e-mail (the owner), or null. The M365 account is bound to it. */
function sessionEmail(): string | null {
  const s = authStatus()
  return s.signedIn && s.email ? s.email : null
}

function buildAccount(deps: M365BootstrapDeps, client: EntraClient): M365Account {
  return createM365Account({
    state: createM365StateStore(join(deps.userDataPath(), M365_STATE_FILE)),
    // The event name is not in the closed AuditEvent union yet (same typing gap as custom MCP's audit lines).
    audit: (event, detail) => auditLog(event as never, detail as never),
    client,
    sessionAccount: () => {
      const email = sessionEmail()
      const domain = readConfig()?.allowedDomain
      return email && domain ? { email, allowedDomain: domain } : null
    },
    readConfig: () => {
      const cfg = readConfig()
      return cfg ? { tenantId: cfg.tenantId, clientId: cfg.clientId } : null
    },
    policyAllows: deps.policyAllows,
    openExternal: deps.openExternal
  })
}
