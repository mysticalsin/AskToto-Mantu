/**
 * connector-confirm-window.ts — the connector confirm window (G97, S-04): the one place it is constructed (FF-11).
 *
 * Every connector write waits for the owner's Confirm here, not in the overlay. Script in the overlay renderer (for
 * example injected through rendered model output) cannot click, focus or read another window, and the card's nonce
 * and arguments hash are sent only to this window, so nothing the overlay holds can approve a write.
 *
 * A small titled window above the overlay (same `screen-saver` level, created later so it stacks on top). Sandboxed,
 * context-isolated, no node, its own in-memory partition (no storage shared with the overlay), its own minimal preload
 * (`window.metisConfirm`) and its own bundled page. It may not navigate, redirect, open windows or retitle itself, and
 * it follows the one "Hide from screen capture" setting like every other visible Métis window (R038).
 */
import { BrowserWindow, session } from 'electron'
import { windowPolicy } from '@shared/window-layering'
import { devToolsEnabled } from '../dev-env'
import { pinWindowOnAllWorkspaces } from '../overlay-workspace-pinning'

export interface ConnectorConfirmWindowOptions {
  preload: string
  /** Dev server URL, or null to load the packaged file. */
  devUrl: string | null
  file: string
  /** The Hide from screen capture setting, resolved by the caller. */
  contentProtection: boolean
}

/** What the confirm surface may do with the window. Nothing else of BrowserWindow leaks out. */
export interface ConnectorConfirmWindowHandle {
  /** True for the window's own top frame on its own bundled page. */
  isOwnTopFrame(sender: unknown, frame: { parent: unknown; url: string } | null | undefined): boolean
  /** Visible and focused: the owner is looking at this card. */
  isAttended(): boolean
  send(channel: string, payload: unknown): void
  showAndFocus(): void
  close(): void
  isDestroyed(): boolean
  onClosed(listener: () => void): void
}

export const CONNECTOR_CONFIRM_WINDOW_SIZE = Object.freeze({ width: 460, height: 520 })
const CONNECTOR_CONFIRM_PARTITION = 'connector-confirm'

export function createConnectorConfirmWindow(opts: ConnectorConfirmWindowOptions): ConnectorConfirmWindowHandle {
  const ses = session.fromPartition(CONNECTOR_CONFIRM_PARTITION)
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
  const win = new BrowserWindow({
    ...CONNECTOR_CONFIRM_WINDOW_SIZE,
    // A literal so the window-title audit can read it.
    title: 'Métis confirm',
    skipTaskbar: true,
    show: false,
    center: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: '#14012a',
    webPreferences: {
      preload: opts.preload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      webSecurity: true,
      spellcheck: false,
      partition: CONNECTOR_CONFIRM_PARTITION,
      devTools: devToolsEnabled()
    }
  })
  if (process.platform === 'win32') {
    const keepOffTaskbar = (): void => win.setSkipTaskbar(true)
    keepOffTaskbar()
    win.on('show', keepOffTaskbar)
    win.on('focus', keepOffTaskbar)
  }
  // Above the coach. Same screen-saver level, higher relativeLevel (layering matrix, R038, T1131-024).
  win.setAlwaysOnTop(true, 'screen-saver', windowPolicy('connector-confirm').relativeLevel ?? 0)
  if (process.platform === 'darwin') pinWindowOnAllWorkspaces(win, 'darwin')
  // Hide from screen capture: the one setting every visible Métis window follows (R038).
  win.setContentProtection(opts.contentProtection)
  const contents = win.webContents
  win.on('page-title-updated', (event) => event.preventDefault())
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.on('will-redirect', (event) => event.preventDefault())
  contents.on('will-attach-webview', (event) => event.preventDefault())
  const showAndFocus = (): void => {
    if (win.isDestroyed()) return
    win.show()
    win.focus()
  }
  win.once('ready-to-show', showAndFocus)
  if (opts.devUrl) void contents.loadURL(opts.devUrl)
  else void contents.loadFile(opts.file)
  return {
    isOwnTopFrame(sender, frame) {
      if (win.isDestroyed() || sender !== contents) return false
      return !!frame && frame.parent === null && frame.url === contents.getURL()
    },
    isAttended: () => !win.isDestroyed() && win.isVisible() && win.isFocused(),
    send(channel, payload) {
      if (!win.isDestroyed() && !contents.isDestroyed()) contents.send(channel, payload)
    },
    showAndFocus,
    close() {
      if (!win.isDestroyed()) win.destroy()
    },
    isDestroyed: () => win.isDestroyed(),
    onClosed: (listener) => win.on('closed', listener)
  }
}
