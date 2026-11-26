import { CONNECTOR_CONFIRM_IPC, type ConnectorConfirmCard, type ConnectorConfirmState } from '@shared/connector-confirm'
import type { ConnectorConfirmWindowHandle } from '../../windows/connector-confirm-window'

export type ConfirmWindow = Pick<
  ConnectorConfirmWindowHandle,
  'isOwnTopFrame' | 'isAttended' | 'send' | 'showAndFocus' | 'close' | 'isDestroyed' | 'onClosed'
>

export interface ConnectorConfirmSurfaceDeps {
  /** Opens the dedicated confirm window (production: windows/connector-confirm-window.ts). */
  createWindow(): ConfirmWindow
  /** The owner closed the window: the card is cancelled, nothing runs. */
  cancel(input: { webContentsId: number; proposalId: string; nonce: string }): void
}

export interface IpcSenderLike {
  sender: unknown
  senderFrame?: { parent: unknown; url: string } | null
}

export interface ConnectorConfirmSurface {
  /** The broker's delivery: a card opens (or refreshes) the window; `{proposalId: null}` for that owner closes it. */
  deliver(ownerWebContentsId: number, state: ConnectorConfirmState): void
  /** The owner whose card the confirm window shows, when `event` comes from that window's own top frame; else null. */
  ownerFor(event: IpcSenderLike): number | null
  /** The confirm window is visible and focused. */
  isAttended(): boolean
}

/**
 * Where a connector confirm card is drawn (G97, S-04): a dedicated main-owned window, never the overlay. The overlay
 * renderer receives no card, no nonce and no arguments hash, so no script running there can approve anything. The
 * window shows one card at a time, the newest; closing it cancels that card.
 */
export function createConnectorConfirmSurface(deps: ConnectorConfirmSurfaceDeps): ConnectorConfirmSurface {
  let win: ConfirmWindow | null = null
  let shown: { owner: number; card: ConnectorConfirmCard } | null = null

  const closeWindow = (): void => {
    const current = win
    win = null
    current?.close()
  }

  return {
    deliver(owner, state) {
      if (state.proposalId === null) {
        if (shown?.owner !== owner) return
        shown = null
        closeWindow()
        return
      }
      shown = { owner, card: state }
      if (win && !win.isDestroyed()) {
        win.send(CONNECTOR_CONFIRM_IPC.state, state)
        win.showAndFocus()
        return
      }
      const opened = deps.createWindow()
      win = opened
      opened.onClosed(() => {
        if (win !== opened) return
        win = null
        const open = shown
        shown = null
        // The owner closed the card's window: that is a Cancel.
        if (open) deps.cancel({ webContentsId: open.owner, proposalId: open.card.proposalId, nonce: open.card.nonce })
      })
    },

    ownerFor(event) {
      if (!win || win.isDestroyed() || !shown) return null
      return win.isOwnTopFrame(event.sender, event.senderFrame) ? shown.owner : null
    },

    isAttended() {
      return !!win && !win.isDestroyed() && win.isAttended()
    }
  }
}
