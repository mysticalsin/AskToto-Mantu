import { readConfig } from '../../auth'
import { createMsalEntraClient } from './entra-client'
import { createM365Account, type M365Account } from './m365-account'

export { createGraphRead, GRAPH_TOOLS } from './graph-read'
export type { GraphRead, GraphReadResult } from './graph-read'
export type { M365Account, M365Status, M365StatusView } from './m365-account'

export interface M365BootstrapDeps {
  /** Admin/org policy gate. Callers must default to deny (owner decision (a)). */
  policyAllows: () => boolean
  openExternal: (url: string) => Promise<void>
}

/** Production account: same MSAL app registration and cache as sign-in (auth.ts unchanged). */
export function bootstrapM365(deps: M365BootstrapDeps): M365Account {
  return createM365Account({
    client: createMsalEntraClient(),
    readConfig: () => {
      const cfg = readConfig()
      return cfg ? { tenantId: cfg.tenantId, clientId: cfg.clientId } : null
    },
    policyAllows: deps.policyAllows,
    openExternal: deps.openExternal
  })
}
