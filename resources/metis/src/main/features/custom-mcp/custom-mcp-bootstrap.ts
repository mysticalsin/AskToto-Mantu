import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, safeStorage, type IpcMain, type IpcMainInvokeEvent } from 'electron'
import type { OwnerSessionAuthority } from '../../lifecycle/owner-session-authority'
import { auditLog } from '../../logger'
import { localKeystoreEnabled } from '../../secrets'
import { clearMcpApiKey, getMcpApiKey, setMcpApiKey } from '../../mcp/mcpSecrets'
import {
  connectorCatalog,
  connectorConfirmBroker,
  registerMcpEffectClassifier,
  type ConnectorConfirmRequest,
  type ConfirmOutcome
} from '../connectors'
import { registerCustomMcpIpc } from '../../ipc/custom-mcp-ipc'
import { adminManagedContent, managedPolicyAuthority } from '../../store'
import { isPathAdminOnlyWritableAsync } from '../../win-security'
import { auditSink } from './audit'
import { createCustomMcpService, type CustomMcpSecrets, type CustomMcpWire } from './custom-mcp-service'
import { catalogEntries, createCatalogDraft } from './catalog'
import { m365Refusal, readCustomMcpPolicy, type CustomMcpPolicy } from './policy'
import { createCustomMcpRegistry, createFileCustomMcpStore, type CustomMcpStore } from './registry'
import {
  adaptCompanyCall,
  attachCompanyAsk,
  companyRowFromRegistration,
  createCompanyLink,
  installCompanyLink
} from './company-link'
import { createResearchSource } from './research-source'
import { createCustomMcpSecretStore } from './secret-store'
import { createStdioLauncher, type StdioLauncher } from './stdio-launch'
import { createRegisteredStdioSpawn } from './stdio-registered-spawn'
import type { StdioChild } from './stdio-transport'
import { killTree } from './win-spawn'
import { createWire } from './wire'

/** Fail closed: a policy that cannot be read means Microsoft 365 is not allowed. */
export function m365PolicyAllows(policy: () => CustomMcpPolicy): boolean {
  try {
    return m365Refusal(policy()) === null
  } catch {
    return false
  }
}

export interface CustomMcpBootstrapDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow(event: IpcMainInvokeEvent): void
  requireAuth(): boolean
  ownerSession: Pick<OwnerSessionAuthority, 'currentOwnerKey' | 'currentTenantKey' | 'onRevoked'>
  userDataPath(): string
  /** Test seams; production reads admin policy, mcpSecrets and the real https wire. */
  policy?(): CustomMcpPolicy
  secrets?: CustomMcpSecrets
  wire?: CustomMcpWire
  stdio?: StdioLauncher
  store?: CustomMcpStore
  confirm?: { issue(request: ConnectorConfirmRequest): Promise<ConfirmOutcome> }
  catalogRevision?(): number
}

/**
 * The per-user managed file can only restrict. An unreadable or absent file means no restriction
 * from this source.
 */
async function readUserManaged(userDataPath: () => string): Promise<string | null> {
  try {
    return await readFile(join(userDataPath(), 'managed-config.json'), 'utf8')
  } catch {
    return null
  }
}

/** Main-only custom MCP: scoped registry, policy-gated service on the G60 executor, and the Settings IPC. */
export function bootstrapCustomMcp(deps: CustomMcpBootstrapDeps) {
  const registeredSpawn = createRegisteredStdioSpawn()
  const scope = () => {
    const ownerKey = deps.ownerSession.currentOwnerKey()
    const tenantKey = deps.ownerSession.currentTenantKey()
    return ownerKey && tenantKey ? { ownerKey, tenantKey } : null
  }
  let userManaged: string | null = null
  // Windows: DPAPI through Electron safeStorage only (refuses to store when unavailable). macOS: no safeStorage; the
  // file backend's master key is in the login Keychain via /usr/bin/security (SEC-T-H4).
  const secretStore = createCustomMcpSecretStore({
    platform: process.platform,
    isPackaged: app.isPackaged,
    localKeystore: localKeystoreEnabled(),
    safeStorage,
    backend: { set: setMcpApiKey, get: getMcpApiKey, clear: clearMcpApiKey }
  })
  const secrets: CustomMcpSecrets = deps.secrets ?? secretStore
  const registry = createCustomMcpRegistry({
    currentScope: scope,
    store: deps.store ?? createFileCustomMcpStore(deps.userDataPath),
    clearSecret: (id) => void secretStore.clear(id)
  })
  const policy: () => CustomMcpPolicy =
    deps.policy ??
    (() => {
      // An admin file that exists but is unreadable, untrusted or invalid denies; only a missing one is "no policy".
      const content = adminManagedContent() // also records a present-but-unreadable/untrusted/invalid file
      return readCustomMcpPolicy(content, userManaged, !managedPolicyAuthority.adminUsable)
    })
  const service = createCustomMcpService({
    registry,
    policy,
    refreshPolicy: deps.policy
      ? undefined
      : async () => {
          userManaged = await readUserManaged(deps.userDataPath)
        },
    secrets,
    wire:
      deps.wire ??
      createWire({
        stdio: {
          spawn: (command, args, options) => registeredSpawn(command, args, options) as unknown as StdioChild,
          killTree: (child) => killTree(child)
        }
      }),
    stdio: deps.stdio ?? createStdioLauncher({ aclTrusted: isPathAdminOnlyWritableAsync }),
    // The shared G64 broker: main mints the proposal, draws the card and takes the owner's decision.
    // Never a renderer id.
    confirm: deps.confirm ?? connectorConfirmBroker(),
    catalogRevision: deps.catalogRevision ?? (() => connectorCatalog.current().revision),
    scope,
    audit: auditSink(auditLog)
  })
  // G64 asks the custom source how to classify a tool; unknown tools are irreversible writes.
  registerMcpEffectClassifier('custom', (input) => service.classify(input))
  const draftFromCatalog = createCatalogDraft({
    policy,
    draft: (input) => service.draft(input),
    registry,
    hasSecret: (id) => secrets.has(id)
  })
  registerCustomMcpIpc(deps.ipcMain, {
    assertMainWindow: deps.assertMainWindow,
    requireAuth: deps.requireAuth,
    service,
    registry,
    catalog: { list: () => catalogEntries(policy()), draft: draftFromCatalog }
  })
  deps.ownerSession.onRevoked((ref, reason) => {
    if (reason !== 'sign-out' && reason !== 'auth-changed') return
    void service.onRevoked({ ownerKey: ref.ownerKey, tenantKey: ref.tenantKey })
  })
  // CAP-30: the Ask research source. Only owner-opted, read-class, single-query tools are ever called
  // (research-source).
  // Microsoft 365 is not passed yet: it needs the owner opt-in store, so it stays out of Ask until then.
  // Company knowledge is opt-in and read on Ask or Recall only. Capture start does not call it.
  const company = createCompanyLink({
    list: async () => (await registry.list()).map(companyRowFromRegistration),
    callTool: adaptCompanyCall((input) => service.callTool(input)),
    requestEnable: (input) =>
      service.requestEnable({
        id: input.id,
        ...(input.allowedTools ? { allowedTools: input.allowedTools } : {}),
        ownerWebContentsId: input.ownerWebContentsId
      }),
    setCatalogId: (id, catalogId) => registry.setCatalogId(id, catalogId)
  })
  installCompanyLink(company)
  const research = attachCompanyAsk(
    createResearchSource({
      enabled: () => scope() !== null,
      registry,
      service
    }),
    company
  )
  // The real policy source for the Microsoft 365 Settings card: admin `customMcp.m365.enabled`,
  // off under the kill switch.
  return {
    registry,
    service,
    research,
    m365Allowed: (): boolean => m365PolicyAllows(policy)
  }
}
