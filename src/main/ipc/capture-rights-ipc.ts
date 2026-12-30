/**
 * capture-rights-ipc.ts: the two IPC calls behind the one guided permissions flow. Both check their sender with
 * the caller's assertMainWindow. The renderer only names a right; main decides what to open or raise, and the
 * pane URL always comes from the allowlisted captureRightPaneUrl.
 */
import { desktopCapturer, ipcMain, shell, systemPreferences } from 'electron'
import { CAPTURE_RIGHTS_IPC, type CaptureRightKind } from '@shared/capture-rights'
import { createCaptureRights } from '../capture-permissions/capture-rights'
import { probeScreenWithHistory } from '../capture-permissions/screen-permission-runtime'
import { auditLog } from '../logger'
import { getPlatformPermissions } from '../platform-perms'

type AssertMainWindow = (event: Electron.IpcMainInvokeEvent) => void

export function registerCaptureRightsIpc(
  assertMainWindow: AssertMainWindow,
  opts?: { beforeOpenExternal?: () => void }
): void {
  const rights = createCaptureRights({
    platform: process.platform,
    systemVersion: process.getSystemVersion(),
    systemPreferences: {
      getMediaAccessStatus: (kind) => systemPreferences.getMediaAccessStatus(kind),
      askForMediaAccess: (kind) => systemPreferences.askForMediaAccess(kind)
    },
    desktopCapturer,
    shell: {
      openExternal: async (url: string) => {
        opts?.beforeOpenExternal?.()
        return await shell.openExternal(url, { activate: true })
      }
    },
    // The Mac's own prompt for this capture offers "Open System Settings": get out of the way before it is raised.
    probeScreen: () => {
      opts?.beforeOpenExternal?.()
      return probeScreenWithHistory()
    },
    readPerms: getPlatformPermissions,
    audit: (event, data) => auditLog(event, data)
  })
  ipcMain.handle(CAPTURE_RIGHTS_IPC.ask, async (e, kind: unknown) => {
    assertMainWindow(e)
    return await rights.ask(kind as CaptureRightKind)
  })
  ipcMain.handle(CAPTURE_RIGHTS_IPC.testScreen, async (e) => {
    assertMainWindow(e)
    return await rights.testScreen()
  })
}
