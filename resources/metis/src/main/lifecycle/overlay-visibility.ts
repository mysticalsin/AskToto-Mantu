/**
 * What follows the overlay window's shown state.
 *
 *   - The App Nap hold (M2-0518, overlay-suspension-hold.ts).
 *   - The visibility signal to the overlay's own renderer. A shown overlay keeps background throttling
 *     off, so the page does not report hidden on its own. A hidden or minimized overlay allows it.
 *     The signal still pauses the orbs when the window is hidden.
 *
 * Invariants:
 *   - The signal goes only to the bound window's own webContents, captured at bind time. It is never broadcast,
 *     so no other window (dictation HUD, previews, a replaced overlay) hears it.
 *   - Push only: no ipcMain handler, so there is no request surface to validate.
 *   - Sent on a change of state and on every renderer (re)load; nothing once the window or renderer is gone.
 */
import { OVERLAY_VISIBILITY_IPC, type OverlayVisibility } from '../../shared/overlay-visibility-ipc'
import { bindIdleChromiumSurface, type IdleChromiumWindow } from './idle-chromium'
import {
  holdAppSuspensionWhileVisible,
  type SuspensionBlocker,
  type SuspensionHoldWindow
} from './overlay-suspension-hold'

/** The slice of BrowserWindow the signal reads. */
export interface OverlayVisibilityWindow {
  isDestroyed(): boolean
  isVisible(): boolean
  isMinimized(): boolean
  on(event: 'show' | 'hide' | 'minimize' | 'restore', listener: () => void): unknown
  webContents: {
    isDestroyed(): boolean
    send(channel: string, payload: OverlayVisibility): void
    on(event: 'did-finish-load', listener: () => void): unknown
  }
}

export function publishOverlayVisibility(win: OverlayVisibilityWindow): void {
  const contents = win.webContents
  let seq = 0
  let last: boolean | null = null
  const publish = (always: boolean): void => {
    if (win.isDestroyed() || contents.isDestroyed()) return
    const visible = win.isVisible() && !win.isMinimized()
    if (!always && visible === last) return
    last = visible
    seq += 1
    contents.send(OVERLAY_VISIBILITY_IPC.changed, { visible, seq })
  }
  for (const event of ['show', 'hide', 'minimize', 'restore'] as const) win.on(event, () => publish(false))
  contents.on('did-finish-load', () => publish(true))
  if (!win.isDestroyed()) last = win.isVisible() && !win.isMinimized()
}

/** One binding per overlay window: the App Nap hold and the renderer's visibility signal. */
export function bindOverlayShownState(
  win: OverlayVisibilityWindow & SuspensionHoldWindow,
  blocker: SuspensionBlocker
): void {
  holdAppSuspensionWhileVisible(win, blocker)
  publishOverlayVisibility(win)
  bindIdleChromiumSurface(win as unknown as IdleChromiumWindow)
}
