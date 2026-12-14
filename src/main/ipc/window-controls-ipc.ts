/**
 * window-controls-ipc.ts — Minimize for the first-run window (owner, 2026-11-19: setup had no way out). Quit uses
 * the existing quit channel. Sender-checked; minimizing never touches settings or capture.
 */
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import { IPC } from '@shared/ipc'

export interface WindowControlsIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  getWindow: () =>
    | (Pick<BrowserWindow, 'isDestroyed' | 'isMinimizable' | 'minimize'> &
        Partial<Pick<BrowserWindow, 'setAlwaysOnTop' | 'once'>>)
    | null
  platform?: NodeJS.Platform
  onRestore?: (w: BrowserWindow) => void
}

export function registerWindowControlsIpc(deps: WindowControlsIpcDependencies): void {
  deps.ipcMain.handle(IPC.windowMinimizeOs, (event) => {
    deps.assertMainWindow(event)
    const w = deps.getWindow()
    if (!w || w.isDestroyed() || !w.isMinimizable()) return
    const platform = deps.platform ?? process.platform
    if (platform === 'darwin' && typeof w.setAlwaysOnTop === 'function') {
      w.setAlwaysOnTop(false)
      if (typeof w.once === 'function') {
        w.once('restore', () => {
          if (!w.isDestroyed()) deps.onRestore?.(w as BrowserWindow)
        })
      }
    }
    w.minimize()
  })
}
