/**
 * Capture protection for the coach window (BUG-H-T1131-002).
 *
 * CP is content protection: Hide from screen capture. The same bit covers the
 * overlay, the Intelligence dashboard, and Home (`ASKTOTO_DISABLE_CP` is the
 * unpackaged hatch). The coach window is created with that bit. A later settings
 * save or a managed-config drift re-applies it on those windows and used to
 * leave the coach on the value it opened with.
 *
 * This module does not construct the coach window. Any live window titled
 * "Métis Coach", or whose document is coach.html, is refreshed from here so a
 * settings change reaches it on macOS and Windows without a restart.
 */
import { BrowserWindow } from 'electron'
import { devEnv } from '../dev-env'
import { getSettings } from '../store'

/** Title of the coach BrowserWindow and of coach.html. */
export const COACH_WINDOW_TITLE = 'Métis Coach'

/** The capture decision the overlay already uses. Packaged builds ignore the hatch. */
export function coachCaptureOn(): boolean {
  return !devEnv('ASKTOTO_DISABLE_CP') && Boolean(getSettings().contentProtection)
}

function isCoachDocument(url: string): boolean {
  try {
    return new URL(url).pathname.endsWith('/coach.html')
  } catch {
    return false
  }
}

function isCoachWindow(win: BrowserWindow): boolean {
  if (win.isDestroyed()) return false
  if (win.getTitle() === COACH_WINDOW_TITLE) return true
  try {
    return isCoachDocument(win.webContents.getURL())
  } catch {
    return false
  }
}

/** Re-apply Hide from screen capture on every live coach window. */
export function syncCoachContentProtection(): void {
  const on = coachCaptureOn()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!isCoachWindow(win)) continue
    try {
      win.setContentProtection(on)
    } catch {
      // A window can die between the destroyed check and the call. Keep going.
    }
  }
}
