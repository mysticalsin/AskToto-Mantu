import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, safeStorage, type IpcMain, type IpcMainInvokeEvent } from 'electron'
import type { OwnerSessionAuthority } from '../../lifecycle/owner-session-authority'
import { auditLog } from '../../logger'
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
import { createEntraBearer, type EntraTokenSource } from './entra-auth'
import { closedEntraTokenSource } from './entra-session-source'
import { createCustomMcpService, type CustomMcpSecrets, type CustomMcpWire } from './custom-mcp-service'
import { listedHttpsServer, m365Refusal, readCustomMcpPolicy, researchToolNamed, type CustomMcpPolicy } from './policy'
import { createCustomMcpRegistry, createFileCustomMcpStore, type CustomMcpStore, type Registration } from './registry'
import { createResearchSource } from './research-source'
import { createCustomMcpSecretStore } from './secret-store'
import { createStdioLauncher, type StdioLauncher } from './stdio-launch'
import { createRegisteredStdioSpawn } from './stdio-registered-spawn'
import type { StdioChild } from './stdio-transport'
import { createStdioSupervisor } from './stdio-live'
import { killTree, killTreeNow } from './win-spawn'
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
  /** Production (owner-session wiring) passes the m365 session-account source; absent = closed (mints nothing). */
  entraTokens?: EntraTokenSource
  stdio?: StdioLauncher
  store?: CustomMcpStore
  confirm?: { issue(request: ConnectorConfirmRequest): Promise<ConfirmOutcome> }
  catalogRevision?(): number
}

/** The per-user managed file can only restrict; an unreadable or absent file means "no restriction from this source". */
async function readUserManaged(userDataPath: () => string): Promise<string | null> {
  try {
    return await readFile(join(userDataPath(), 'managed-config.json'), 'utf8')
  } catch {
    return null
  }
}

function readUserManagedSync(userDataPath: () => string): string | null {
  try {
    return readFileSync(join(userDataPath(), 'managed-config.json'), 'utf8')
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
    localKeystore: !!process.env.ASKTOTO_LOCAL_KEYSTORE,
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
  // Every stdio server is tracked until its tree is killed; whatever is still alive at app quit is swept.
  const supervisor = createStdioSupervisor({
    // Spawned through the boot-reaper registration so a hard kill leaves no orphan (WIN-UNBLOCK).
    spawn: (command, args, options) => registeredSpawn(command, args, options) as unknown as StdioChild,
    killTree: (child) => killTree(child),
    killNow: (child) => killTreeNow(child),
    onWillQuit: (listener) => app.once('will-quit', listener)
  })
  const stdioLauncher = deps.stdio ?? createStdioLauncher({ aclTrusted: isPathAdminOnlyWritableAsync })
  const service = createCustomMcpService({
    registry,
    policy,
    refreshPolicy: deps.policy
      ? undefined
      : async () => {
          userManaged = await readUserManaged(deps.userDataPath)
        },
    secrets,
    // Entra bearer for owner-registered remote servers: the session account only, per call, fail closed (CAP-30 G).
    entra: createEntraBearer(deps.entraTokens ?? closedEntraTokenSource),
    wire:
      deps.wire ??
      createWire({
        stdio: { spawn: supervisor.spawn, killTree: supervisor.killTree }
      }),
    stdio: stdioLauncher,
    // The shared G64 broker: main mints the proposal, draws the card and takes the owner's decision. Never a renderer id.
    confirm: deps.confirm ?? connectorConfirmBroker(),
    catalogRevision: deps.catalogRevision ?? (() => connectorCatalog.current().revision),
    scope,
    audit: auditSink(auditLog)
  })
  // G64 asks the custom source how to classify a tool; unknown tools are irreversible writes.
  registerMcpEffectClassifier('custom', (input) => service.classify(input))
  registerCustomMcpIpc(deps.ipcMain, {
    assertMainWindow: deps.assertMainWindow,
    requireAuth: deps.requireAuth,
    service,
    registry
  })
  deps.ownerSession.onRevoked((ref, reason) => {
    if (reason !== 'sign-out' && reason !== 'auth-changed') return
    void service.onRevoked({ ownerKey: ref.ownerKey, tenantKey: ref.tenantKey })
  })
  // CAP-30: the Ask research source. Only owner-opted, read-class, single-query tools are ever called (research-source).
  // Microsoft 365 Graph is deliberately NOT a research source: mail/calendar/file content never reaches the model
  // prompt through this seam (no admin-named read-only Graph tool exists), so it stays out of Ask.
  // F8: the gate itself checks the signed-in scope AND the organisation policy (allow, kill switch), not only the scope.
  const researchEnabled = (): boolean => {
    if (scope() === null) return false
    const p = policy()
    return p.allow && !p.killSwitch
  }
  // F6: only a tool the admin's entry names (an explicit tools list) may be used for Ask.
  const researchNamed = (reg: Registration, tool: string): boolean => {
    const p = policy()
    if (reg.transport.kind === 'stdio') {
      const listed = stdioLauncher.listed(reg.transport, p)
      return listed.listed && researchToolNamed(listed.entry, tool)
    }
    const listed = listedHttpsServer(p, reg.transport.url)
    return listed.listed && researchToolNamed(listed.entry, tool)
  }
  const research = createResearchSource({
    enabled: researchEnabled,
    adminNamesTool: researchNamed,
    registry,
    service
  })
  // The real policy source for the Microsoft 365 Settings card: admin `customMcp.m365.enabled`, off under the kill switch.
  // AUDIT3-N6: the per-user layer is re-read from disk at call time (a few bytes, Settings-card cadence), so this
  // answer never trails a user-file change until some custom-MCP call happens to refresh the cached copy.
  const m365Policy: () => CustomMcpPolicy = deps.policy
    ? policy
    : () => {
        userManaged = readUserManagedSync(deps.userDataPath)
        return policy()
      }
  return { registry, service, research, m365Allowed: (): boolean => m365PolicyAllows(m365Policy) }
}
