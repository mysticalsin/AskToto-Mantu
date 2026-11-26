import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import {
  CONNECTOR_CONFIRM_IPC,
  ConnectorConfirmCancellationSchema,
  ConnectorConfirmDecisionSchema,
  type ConnectorConfirmState
} from '@shared/connector-confirm'
import type { ConnectorConfirmBroker } from '../features/connectors/connector-confirm-broker'
import type { ConnectorConfirmSurface } from '../features/connectors/connector-confirm-surface'

export interface ConnectorConfirmIpcDeps {
  requireAuth(): boolean
  broker: Pick<ConnectorConfirmBroker, 'current' | 'decide' | 'cancel'>
  /** The dedicated confirm window: who may call, for which owner, and whether the owner is looking at it. */
  surface: Pick<ConnectorConfirmSurface, 'ownerFor' | 'isAttended'>
  /** Content-free audit of a refused sender. */
  denied?(channel: string): void
}

/**
 * The connector confirm card's IPC (G64; G97 S-04). Every handler accepts only the dedicated confirm window's own top
 * frame: the overlay, a subframe or any other window is refused, so script in the overlay renderer can neither read a
 * card's nonce nor decide one. The owner comes from the window main opened for that owner's card, never from the
 * payload. Without a signed-in session no card is returned and no decision is accepted.
 */
export function registerConnectorConfirmIpc(ipcMain: Pick<IpcMain, 'handle'>, deps: ConnectorConfirmIpcDeps): void {
  const ownerOf = (event: IpcMainInvokeEvent, channel: string): number => {
    const owner = deps.surface.ownerFor(event)
    if (owner === null) {
      try {
        deps.denied?.(channel)
      } catch {
        /* audit is best effort */
      }
      throw new Error('IPC denied: sender is not the confirm window')
    }
    return owner
  }
  ipcMain.handle(CONNECTOR_CONFIRM_IPC.current, (event: IpcMainInvokeEvent): ConnectorConfirmState => {
    const owner = ownerOf(event, CONNECTOR_CONFIRM_IPC.current)
    return deps.requireAuth() ? deps.broker.current(owner) : { proposalId: null }
  })
  ipcMain.handle(CONNECTOR_CONFIRM_IPC.decide, (event: IpcMainInvokeEvent, raw: unknown) => {
    const owner = ownerOf(event, CONNECTOR_CONFIRM_IPC.decide)
    if (!deps.requireAuth()) return { ok: false, reason: 'auth_required' } as const
    const parsed = ConnectorConfirmDecisionSchema.safeParse(raw)
    if (!parsed.success) return { ok: false, reason: 'invalid_input' } as const
    if (parsed.data.confirm && !deps.surface.isAttended()) return { ok: false, reason: 'not_attended' } as const
    return deps.broker.decide({ ...parsed.data, webContentsId: owner })
  })
  ipcMain.handle(CONNECTOR_CONFIRM_IPC.cancel, (event: IpcMainInvokeEvent, raw: unknown) => {
    const owner = ownerOf(event, CONNECTOR_CONFIRM_IPC.cancel)
    const parsed = ConnectorConfirmCancellationSchema.safeParse(raw)
    return { ok: parsed.success && deps.broker.cancel({ ...parsed.data, webContentsId: owner }) }
  })
}
