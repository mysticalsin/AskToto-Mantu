import { join } from 'node:path'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { authStatus, readConfig } from '../../auth'
import { registerM365Ipc } from '../../ipc/m365-ipc'
import { adminConsentUrl } from './admin-consent-url'
import { m365Scopes } from './scopes'
import { auditLog } from '../../logger'
import { createMsalEntraClient, type EntraClient, type EntraResourceOutcome } from './entra-client'
import { createGraphRead, type GraphRead, type GraphTokenOutcome } from './graph-read'
import { createM365Account, type M365Account } from './m365-account'
import { createM365StateStore, M365_STATE_FILE, type M365StateStore } from './m365-state-store'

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
  /** Settings IPC (status / connect / disconnect / admin link). Omitted in tests that only exercise the account. */
  ipc?: {
    ipcMain: Pick<IpcMain, 'handle'>
    assertMainWindow(event: IpcMainInvokeEvent): void
    requireAuth(): boolean
  }
}

/** The org's admin-consent link for the three read scopes; null without config or when policy denies. */
function buildAdminLink(deps: M365BootstrapDeps): string | null {
  const cfg = readConfig()
  if (!cfg || !deps.policyAllows()) return null
  try {
    return adminConsentUrl({
      tenant: cfg.tenantId,
      clientId: cfg.clientId,
      scopes: m365Scopes({ mail: true, calendar: true, files: true }),
      redirectUri: 'http://127.0.0.1'
    })
  } catch {
    return null
  }
}

/**
 * Production account and Graph reader: same MSAL app registration and cache as sign-in (auth.ts unchanged). The
 * reader's only token source is `EntraClient.graphToken`, bound to the signed-in session account.
 */
export function bootstrapM365(deps: M365BootstrapDeps): { account: M365Account; graphRead: GraphRead } {
  const client = deps.entra ?? createMsalEntraClient({ sessionEmail })
  const state = createM365StateStore(join(deps.userDataPath(), M365_STATE_FILE))
  const account = buildAccount(deps, client, state)
  // The shared sign-in stays cached after Disconnect, so a Graph token is only minted while the owner's marker says connected.
  // AUDIT3-N7: admin policy and the kill switch (policyAllows, re-read on every call) gate the token too, not just the marker.
  const getToken = async (scope: string): Promise<GraphTokenOutcome> =>
    deps.policyAllows() && (await state.read()).connected ? client.graphToken(scope) : { ok: false, kind: 'expired' }
  const graphRead = createGraphRead({ getToken, ...deps.graph })
  if (deps.ipc) {
    registerM365Ipc(deps.ipc.ipcMain, {
      assertMainWindow: deps.ipc.assertMainWindow,
      requireAuth: deps.ipc.requireAuth,
      account,
      adminConsentUrl: () => buildAdminLink(deps)
    })
  }
  deps.ownerSession.onRevoked((_ref, reason) => {
    if (reason !== 'sign-out' && reason !== 'auth-changed') return
    void account.onSignedOut()
  })
  return { account, graphRead }
}

/**
 * The Entra token source for custom MCP `entra` registrations: the same MSAL app and encrypted cache as sign-in, a
 * resource-scoped bearer minted silently per call for the signed-in session account only (tenant and allowed domain
 * checked, any difference fails closed). Never stored or logged. The owner-session wiring passes it to custom MCP.
 */
export function createSessionEntraTokenSource(): {
  token(scope: string): Promise<EntraResourceOutcome>
} {
  const client = createMsalEntraClient({ sessionEmail })
  return { token: (scope) => client.resourceToken(scope) }
}

/** The signed-in Métis session e-mail (the owner), or null. The M365 account is bound to it. */
function sessionEmail(): string | null {
  const s = authStatus()
  return s.signedIn && s.email ? s.email : null
}

function buildAccount(deps: M365BootstrapDeps, client: EntraClient, state: M365StateStore): M365Account {
  return createM365Account({
    state,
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
