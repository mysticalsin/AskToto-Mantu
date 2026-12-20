import { BrowserWindow, session } from 'electron'
import { scheduleFirstShow } from '../lifecycle/first-show'

const ARTIFACT_PREVIEW_PARTITION = 'artifact-preview'

let current: BrowserWindow | null = null

/**
 * The one place a preview window is built (G55, FF-11). The page is main-built, escaped, script-free HTML carrying its
 * own CSP. The window has no preload (so no `window.toto`), no node, JavaScript off, its own in-memory partition, and
 * may not navigate or open anything.
 */
export function openArtifactPreviewWindow(doc: { title: string; html: string }): void {
  if (current && !current.isDestroyed()) current.destroy()
  const ses = session.fromPartition(ARTIFACT_PREVIEW_PARTITION)
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
  const win = new BrowserWindow({
    width: 720,
    height: 600,
    title: 'Métis preview',
    skipTaskbar: true,
    show: false, // shown on ready-to-show (or its fallback), so no unpainted frame is ever on screen
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
      webviewTag: false,
      webSecurity: true,
      partition: ARTIFACT_PREVIEW_PARTITION,
      devTools: false
    }
  })
  current = win
  if (process.platform === 'win32') {
    const keepOffTaskbar = (): void => win.setSkipTaskbar(true)
    keepOffTaskbar()
    win.on('show', keepOffTaskbar)
    win.on('focus', keepOffTaskbar)
  }
  win.setContentProtection(true)
  scheduleFirstShow(win, () => win.show())
  win.setTitle(doc.title)
  win.on('page-title-updated', (event) => event.preventDefault())
  win.on('closed', () => {
    if (current === win) current = null
  })
  const contents = win.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.on('will-redirect', (event) => event.preventDefault())
  void contents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(doc.html)}`)
}

/** Ends the preview with the owner it was shown for: the window has no bridge and cannot react to a sign-out itself. */
export function closeArtifactPreviewWindow(): void {
  if (current && !current.isDestroyed()) current.destroy()
  current = null
}
