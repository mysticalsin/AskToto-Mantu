import { join } from 'node:path'
import { readConfig } from '../../auth'
import { auditLog } from '../../logger'
import { createMsalEntraClient } from './entra-client'
import { createM365Account, type M365Account } from './m365-account'
import { createM365StateStore, M365_STATE_FILE } from './m365-state-store'

export { createGraphRead, GRAPH_TOOLS } from './graph-read'
export type { GraphRead, GraphReadResult } from './graph-read'
export type { M365Account, M365Status, M365StatusView } from './m365-account'

export interface M365BootstrapDeps {
  /** Admin/org policy gate. Callers must default to deny (owner decision (a)). */
  policyAllows: () => boolean
  openExternal: (url: string) => Promise<void>
  userDataPath: () => string
  ownerSession: { onRevoked(listener: (ref: unknown, reason: string) => void): unknown }
}

/** Production account: same MSAL app registration and cache as sign-in (auth.ts unchanged). */
export function bootstrapM365(deps: M365BootstrapDeps): M365Account {
  const account = buildAccount(deps)
  deps.ownerSession.onRevoked((_ref, reason) => {
    if (reason !== 'sign-out' && reason !== 'auth-changed') return
    void account.onSignedOut()
  })
  return account
}

function buildAccount(deps: M365BootstrapDeps): M365Account {
  return createM365Account({
    state: createM365StateStore(join(deps.userDataPath(), M365_STATE_FILE)),
    // The event name is not in the closed AuditEvent union yet (same typing gap as custom MCP's audit lines).
    audit: (event, detail) => auditLog(event as never, detail as never),
    client: createMsalEntraClient(),
    readConfig: () => {
      const cfg = readConfig()
      return cfg ? { tenantId: cfg.tenantId, clientId: cfg.clientId } : null
    },
    policyAllows: deps.policyAllows,
    openExternal: deps.openExternal
  })
}
