import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { IPC } from '@shared/ipc'

export interface OverlayUtilityIpcDeps {
  ipcMain: IpcMain
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  getShortcutFailures: () => Array<{ action: string; accel: string }>
  anchorTopCenter: () => void
  restoreBarWidth: () => void
  noteOverlay: (reason: 'renderer') => void
  toggleVisible: () => void
}

export function registerOverlayUtilityIpc(deps: OverlayUtilityIpcDeps): void {
  const {
    ipcMain,
    assertMainWindow,
    getShortcutFailures,
    anchorTopCenter,
    restoreBarWidth,
    noteOverlay,
    toggleVisible
  } = deps

  ipcMain.handle(IPC.shortcutFailures, (e) => {
    assertMainWindow(e)
    return getShortcutFailures()
  })

  ipcMain.handle(IPC.windowAnchorTop, (e) => {
    assertMainWindow(e)
    anchorTopCenter()
    noteOverlay('renderer')
  })

  ipcMain.handle(IPC.windowRevealWidth, (e) => {
    assertMainWindow(e)
    restoreBarWidth()
    noteOverlay('renderer')
  })

  ipcMain.handle(IPC.windowToggle, (e) => {
    assertMainWindow(e)
    toggleVisible()
  })
}
