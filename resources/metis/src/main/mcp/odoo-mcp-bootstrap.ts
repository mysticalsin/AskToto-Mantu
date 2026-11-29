import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import type { OdooConnectInput } from '@shared/odoo-mcp'
import { connectorApprovalLedger } from '../features/connectors/approval-ledger'
import { registerOdooMcpIpc } from '../ipc/odoo-mcp-ipc'
import { createOdooHub, type OdooConfirmRequest, type OdooHubDeps, type OdooSecretStore } from './odoo-hub'

export interface OdooMcpBootstrapDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow(event: IpcMainInvokeEvent): void
  requireAuth(): boolean
  secrets: OdooSecretStore
  confirm: OdooHubDeps['confirm']
  fetch?: typeof fetch
  audit?: OdooHubDeps['audit']
  timeoutMs?: number
}

type SpentApproval = { proposalId: string; argsHash: string }

/**
 * Adapts the shared connector confirm card. The renderer never receives the approval id.
 * The card's revision is the live connector catalog revision: the broker rejects a confirm when they differ.
 * A granted card spends the approval the broker minted, so the same approval cannot authorize a second write.
 */
export function odooConfirmFromBroker(
  broker: {
    issue(request: {
      ownerWebContentsId: number
      opId: string
      revision: number
      argsHash: string
      effectClass: 'irreversible_write'
      summary: string
      connectorLabel: string
      details?: readonly { label: string; value: string }[]
    }): Promise<{ confirmed: true; approval: SpentApproval } | { confirmed: false }>
  },
  catalogRevision: () => number,
  ledger: { consume(approval: SpentApproval): boolean } = connectorApprovalLedger()
): (request: OdooConfirmRequest) => Promise<{ confirmed: boolean; argsHash: string }> {
  return async (request) => {
    const outcome = await broker.issue({
      ownerWebContentsId: request.ownerWebContentsId,
      opId: request.opId,
      revision: catalogRevision(),
      argsHash: request.argsHash,
      effectClass: 'irreversible_write',
      summary: request.summary,
      connectorLabel: 'Odoo',
      details: request.details
    })
    const granted =
      outcome.confirmed &&
      outcome.approval.argsHash === request.argsHash &&
      ledger.consume(outcome.approval)
    return { confirmed: granted, argsHash: request.argsHash }
  }
}

export function bootstrapOdooMcp(deps: OdooMcpBootstrapDeps) {
  const hub = createOdooHub({
    fetch: deps.fetch ?? fetch,
    secrets: deps.secrets,
    confirm: deps.confirm,
    audit: deps.audit,
    timeoutMs: deps.timeoutMs
  })
  registerOdooMcpIpc(deps.ipcMain, {
    assertMainWindow: deps.assertMainWindow,
    requireAuth: deps.requireAuth,
    hub
  })
  return hub
}

export type { OdooConnectInput }
