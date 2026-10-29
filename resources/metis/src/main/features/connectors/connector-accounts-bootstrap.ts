import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { authStatus, getGraphTokenOutcome } from '../../auth'
import type { GraphTokenOutcome } from '../../auth-graph-token-outcome'
import type { OwnerSessionAuthority } from '../../lifecycle/owner-session-authority'
import { createFileConnectorAccountStore } from './account-store'
import type { ConnectorAccountStore } from './account-store'
import type { ConnectorAccountVerificationSignal } from './account-registry'
import { createConnectorAccountRegistry } from './account-registry'
import { ACCOUNT_CHOICE_IPC, type AccountChoiceState } from '@shared/connector-account-choice'
import { registerAccountChoiceIpc } from '../../ipc/connector-account-choice-ipc'
import { registerConnectorConfirmIpc } from '../../ipc/connector-confirm-ipc'
import { registerConnectorAccountsIpc } from '../../ipc/connector-accounts-ipc'
import { registerAppleCalendarIpc } from '../../ipc/apple-calendar-ipc'
import type { EventKitHost } from '../../infra/process/eventkit-helper-host'
import {
  accountChoiceBroker,
  configureAccountChoiceDelivery,
  configureConnectorAccountRuntime,
  configureConnectorConfirmDelivery,
  connectorCatalog,
  connectorConfirmBroker,
  runConnectorWriteDetailed
} from './connector-runtime'
import { productionEventKit } from './connector-handlers'
import { auditLog } from '../../logger'
import { configureMcpCallRuntime, createMcpCallRuntime } from './mcp-call-runtime'
import { connectorApprovalLedger } from './approval-ledger'
import { createConnectorConfirmSurface, type ConfirmWindow } from './connector-confirm-surface'

export interface ConnectorAccountsBootstrapDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow(event: IpcMainInvokeEvent): void
  requireAuth(): boolean
  ownerSession: Pick<OwnerSessionAuthority, 'currentOwnerKey' | 'currentTenantKey' | 'onRevoked'>
  userDataPath(): string
  onWillQuit(listener: () => void): void
  /** How an account choice card reaches its owner window (production: `webContents.fromId(id)?.send`). */
  sendToWebContents?(webContentsId: number, channel: string, state: AccountChoiceState): void
  /** G97: opens the dedicated connector confirm window (production: windows/connector-confirm-window.ts). */
  createConfirmWindow?(): ConfirmWindow
  /** Test seam; production reads only the signed-in main-process auth session. */
  identity?(): { signedIn: boolean; email?: string }
  /** Test seams; production persists to userData and verifies against the main-process Graph token cache. */
  accountStore?: ConnectorAccountStore
  verifyCurrentIdentity?(): Promise<GraphTokenOutcome>
  /** Test seam for the Apple Calendar status/ask calls; production uses the bundled mac helper. */
  eventKit?: Pick<EventKitHost, 'status' | 'ask'>
}

/** Main-only connector account lifecycle: owner/tenant partition, registry, safe account-view IPC and G60 executor. */
export function bootstrapConnectorAccounts(deps: ConnectorAccountsBootstrapDeps) {
  const registry = createConnectorAccountRegistry({
    currentScope: () => {
      const ownerKey = deps.ownerSession.currentOwnerKey()
      const tenantKey = deps.ownerSession.currentTenantKey()
      return ownerKey && tenantKey ? { ownerKey, tenantKey } : null
    },
    store: deps.accountStore ?? createFileConnectorAccountStore(deps.userDataPath)
  })

  const ensureCurrentAccount = async (kind: Parameters<typeof registry.ensureAccount>[0]['kind']) => {
    if (!deps.requireAuth()) return null
    const identity = (deps.identity ?? authStatus)()
    if (!identity.signedIn || !identity.email) return null
    await registry.prepareCurrentScope()
    // Apple Calendar is the Mac itself: still gated on the signed-in Métis owner, and scoped to that owner and tenant.
    if (kind === 'apple_calendar') return registry.ensureAccount({ kind, providerAccountId: 'this-mac' })
    const accountRef = await registry.ensureAccount({ kind, providerAccountId: identity.email })
    const pendingFlows = (await registry.listOnboardingFlows()).filter(
      (flow) => flow.kind === kind && flow.status === 'pending'
    )
    if (pendingFlows.length !== 1) return accountRef
    const [pendingFlow] = pendingFlows
    if (!pendingFlow) return accountRef

    let signal: ConnectorAccountVerificationSignal
    try {
      const outcome = await (deps.verifyCurrentIdentity ?? (() => getGraphTokenOutcome(['User.Read'])))()
      signal = outcome.ok
        ? 'token_refresh_succeeded'
        : outcome.reason === 'transient'
          ? 'token_refresh_transient'
          : 'token_refresh_rejected'
    } catch {
      signal = 'token_refresh_transient'
    }
    await registry.completeOnboarding(pendingFlow.flowId, { kind, providerAccountId: identity.email }, signal)
    return accountRef
  }

  configureConnectorAccountRuntime({ registry, ensureCurrentAccount })
  registerConnectorAccountsIpc(deps.ipcMain, {
    assertMainWindow: deps.assertMainWindow,
    requireAuth: deps.requireAuth,
    registry,
    ensureCurrentAccount: async () => {
      await ensureCurrentAccount('outlook')
    }
  })

  const sendToWebContents = deps.sendToWebContents
  configureAccountChoiceDelivery(
    sendToWebContents ? (id, state) => sendToWebContents(id, ACCOUNT_CHOICE_IPC.state, state) : null
  )
  registerAccountChoiceIpc(deps.ipcMain, {
    assertMainWindow: deps.assertMainWindow,
    requireAuth: deps.requireAuth,
    broker: accountChoiceBroker()
  })
  // G97 (S-04): a confirm card is drawn in its own main-owned window, never pushed to the overlay renderer.
  const createConfirmWindow = deps.createConfirmWindow
  const confirmSurface = createConnectorConfirmSurface({
    createWindow: () => {
      if (!createConfirmWindow) throw new Error('no confirm window')
      return createConfirmWindow()
    },
    cancel: (input) => {
      connectorConfirmBroker().cancel(input)
    }
  })
  configureConnectorConfirmDelivery(createConfirmWindow ? (id, state) => confirmSurface.deliver(id, state) : null)
  configureMcpCallRuntime(
    createMcpCallRuntime({
      confirm: connectorConfirmBroker(),
      catalogRevision: () => connectorCatalog.current().revision,
      audit: (event, metadata) => auditLog(event as never, metadata as never)
    })
  )
  registerConnectorConfirmIpc(deps.ipcMain, {
    requireAuth: deps.requireAuth,
    broker: connectorConfirmBroker(),
    surface: confirmSurface,
    denied: (channel) => auditLog('security.ipc_denied', { reason: 'confirm_window_sender', channel })
  })

  registerAppleCalendarIpc(deps.ipcMain, {
    assertMainWindow: deps.assertMainWindow,
    requireAuth: deps.requireAuth,
    platform: process.platform,
    eventKit: deps.eventKit ?? productionEventKit(),
    create: (input, ownerWebContentsId) =>
      runConnectorWriteDetailed('apple.calendar.event.create', input, { ownerWebContentsId })
  })

  deps.ownerSession.onRevoked((ref, reason) => {
    if (reason !== 'sign-out' && reason !== 'auth-changed') return
    // A pending account choice belongs to the session that raised it: it never resumes under another owner.
    accountChoiceBroker().revokeAll(reason)
    connectorConfirmBroker().revokeAll(reason)
    // G97: an approval confirmed under the old session and not yet spent can no longer run anything.
    connectorApprovalLedger().clear()
    void registry.disconnectOwnerAccounts({ ownerKey: ref.ownerKey, tenantKey: ref.tenantKey })
  })
  deps.onWillQuit(() => {
    void registry.pausePendingFlows('app_quit')
  })

  return { registry, ensureCurrentAccount }
}
