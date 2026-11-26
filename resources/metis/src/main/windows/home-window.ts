/**
 * home-window.ts — the Home window (G51, CAP-27): the one place a BrowserWindow for Home is constructed (FF-11).
 *
 * Home is an ordinary titled, resizable, keyboard-focusable app window at the normal level (not always on top, so it
 * never covers the app the person works in when they switch away). It follows the one "Hide from screen capture"
 * setting like every other visible Métis window (R038), loads only its own bundled page through a minimal preload that
 * reaches the `home:*` channels and nothing else, may not navigate or open windows, and may not retitle itself.
 * Every rule (where it opens, what it shows, who may call it) lives in features/home; this file only maps events.
 */
import { BrowserWindow } from 'electron'
import { HOME_MIN_SIZE, type HomeRect } from '@shared/home-geometry'
import { devToolsEnabled } from '../dev-env'

export interface HomeWindowOptions {
  bounds: HomeRect
  preload: string
  /** Dev server URL, or null to load the packaged file. */
  devUrl: string | null
  file: string
  /** The Hide from screen capture setting, resolved by the caller. */
  contentProtection: boolean
}

/** What the Home runtime may do with the window. Nothing else of BrowserWindow leaks out. */
export interface HomeWindowHandle {
  readonly webContentsId: number
  /** True for the window's own top frame on its own bundled page. */
  isOwnTopFrame(sender: unknown, frame: { parent: unknown; url: string } | null | undefined): boolean
  getBounds(): HomeRect
  setBounds(bounds: HomeRect): void
  setContentProtection(on: boolean): void
  showAndFocus(): void
  send(channel: string): void
  /** Reloads Home's own page: nothing the renderer held survives. */
  reload(): void
  isDestroyed(): boolean
  onBoundsChanged(listener: () => void): void
  onClosed(listener: () => void): void
}

export function createHomeWindow(opts: HomeWindowOptions): HomeWindowHandle {
  const win = new BrowserWindow({
    ...opts.bounds,
    // Must equal HOME_WINDOW_TITLE (held by a test); a literal so the window-title audit can read it.
    title: 'Métis Home',
    show: false,
    minWidth: HOME_MIN_SIZE.width,
    minHeight: HOME_MIN_SIZE.height,
    // The window theme's shell colour, so a slow first paint is never a white flash on a dark desktop.
    backgroundColor: '#14012a',
    fullscreenable: false,
    webPreferences: {
      preload: opts.preload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: devToolsEnabled(),
      webSecurity: true,
      spellcheck: false
    }
  })
  // Hide from screen capture: the one setting every visible Métis window follows (R038).
  win.setContentProtection(opts.contentProtection)
  const contents = win.webContents
  const webContentsId = contents.id
  win.on('page-title-updated', (event) => event.preventDefault())
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.on('will-redirect', (event) => event.preventDefault())
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.show()
      win.focus()
    }
  })
  if (opts.devUrl) void contents.loadURL(opts.devUrl)
  else void contents.loadFile(opts.file)
  return {
    webContentsId,
    isOwnTopFrame(sender, frame) {
      if (win.isDestroyed() || sender !== contents) return false
      return !!frame && frame.parent === null && frame.url === contents.getURL()
    },
    getBounds: () => win.getBounds(),
    setBounds(bounds) {
      if (!win.isDestroyed()) win.setBounds(bounds)
    },
    setContentProtection(on) {
      if (!win.isDestroyed()) win.setContentProtection(on)
    },
    showAndFocus() {
      if (win.isDestroyed()) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    },
    send(channel) {
      if (!win.isDestroyed() && !contents.isDestroyed()) contents.send(channel)
    },
    reload() {
      if (!win.isDestroyed() && !contents.isDestroyed()) contents.reload()
    },
    isDestroyed: () => win.isDestroyed(),
    // macOS and Windows emit `moved` and `resized` once, when the person lets go: no debounce timer is needed.
    onBoundsChanged(listener) {
      win.on('moved', listener)
      win.on('resized', listener)
    },
    onClosed: (listener) => win.on('closed', listener)
  }
}
