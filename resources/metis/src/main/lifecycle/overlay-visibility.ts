/**
 * What follows the overlay window's shown state.
 *
 *   - The App Nap hold (M2-0518, overlay-suspension-hold.ts).
 *   - The visibility signal to the overlay's own renderer. The overlay runs with `backgroundThrottling: false`,
 *     so its page never reports hidden; without this signal the orb loops kept painting behind a hidden or
 *     minimized window.
 *
 * Invariants:
 *   - The signal goes only to the bound window's own webContents, captured at bind time. It is never broadcast,
 *     so no other window (dictation HUD, previews, a replaced overlay) hears it.
 *   - Push only: no ipcMain handler, so there is no request surface to validate.
 *   - Sent on a change of state and on every renderer (re)load; nothing once the window or renderer is gone.
 */
import { OVERLAY_VISIBILITY_IPC, type OverlayVisibility } from '../../shared/overlay-visibility-ipc'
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
}
