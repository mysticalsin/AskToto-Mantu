/**
 * dictation-hud-window.ts: the one small window behind standalone dictation. It is the dictation's own microphone
 * context and the "Métis is listening" indicator, and it has nothing to do with the main window.
 *
 * It is frameless, transparent, always on top, click-through, never focusable and never in the Dock or taskbar. It is
 * shown only with showInactive() so the app the person is typing into keeps the keyboard, and it is excluded from
 * screen capture (Métis's own screenshots must not contain it, whatever the Private View setting says). While idle
 * or hidden it is not kept loaded. METIS_PERF_IDLE_HUD_OFF=1 restores the warm hidden window.
 *
 * Its page loads only the bundled HUD and talks to main over two channels through a minimal preload. The microphone
 * permission lives in a session of its own that grants audio to this window alone, and only while a dictation turn
 * holds the capture host; every other permission is refused. Main accepts events only from this window's top frame.
 */
import { BrowserWindow, screen, session, type IpcMainEvent } from 'electron'
import { DICTATION_HUD_IPC, type DictationHudCommand, type DictationHudEvent } from '@shared/dictation-hud'
import { registerDictationHudIpc } from '../ipc/dictation-hud-ipc'
import { devToolsEnabled } from '../dev-env'
import {
  HUD_ALWAYS_ON_TOP_LEVEL,
  HUD_WINDOW_SIZE,
  hudPlacement,
  hudWindowSpec
} from '../features/dictation-capture/hud-geometry'
import { clampToDisplays } from '@shared/display-target'
import { windowPolicy } from '@shared/window-layering'
import { placeWindowOn } from '../display-target'
import type { HudPort } from '../features/dictation-capture/capture-host'
import { hudBackgroundThrottleAllowed, hudKeepsWarmRenderer } from '../lifecycle/idle-chromium'

export interface DictationHudWindowOptions {
  platform?: NodeJS.Platform
  preload: string
  /** Dev server URL of the HUD page, or null to load the packaged file. */
  devUrl: string | null
  file: string
  /** True while a dictation turn may open the microphone. Read at every permission request. */
  micWanted(): boolean
  /** Work area of the display Métis is set to show on (bottom centre of it). Default: the display under the pointer. */
  workArea?(): { x: number; y: number; width: number; height: number }
  warn?(message: string): void
}

export interface DictationHudWindow extends HudPort {
  /** Warm the hidden window only when METIS_PERF_IDLE_HUD_OFF is exactly `1`. Otherwise the first show creates it. */
  prepare(): void
}

const LIVE_HUD_COMMANDS = new Set(['arm', 'open', 'seal', 'cancel', 'view'])

/**
 * Commands waiting for a page that has not loaded. A disarm before load drops an arm that never
 * reached the page, so a key the person already released does not open the microphone.
 * An open that is already queued still gets the disarm after it.
 */
export function commandsWaitingForHud(
  pending: readonly DictationHudCommand[],
  command: DictationHudCommand
): DictationHudCommand[] {
  if (command.type !== 'disarm') {
    const next = [...pending, command]
    return next.length > 16 ? next.slice(next.length - 16) : next
  }
  const kept = pending.filter((item) => item.type !== 'arm')
  if (!kept.some((item) => item.type === 'open')) return kept
  const next = [...kept, command]
  return next.length > 16 ? next.slice(next.length - 16) : next
}

const PARTITION = 'dictation-hud'

export function createDictationHudWindow(opts: DictationHudWindowOptions): DictationHudWindow {
  const platform = opts.platform ?? process.platform
  let win: BrowserWindow | null = null
  let loaded = false
  let disposed = false
  let stopWatchingScreen: (() => void) | null = null
  const pending: DictationHudCommand[] = []
  const listeners = new Set<(event: DictationHudEvent) => void>()

  const trusted = (event: IpcMainEvent): boolean => {
    const current = win
    if (!current || current.isDestroyed()) return false
    const frame = event.senderFrame
    return (
      event.sender === current.webContents &&
      frame !== null &&
      frame === current.webContents.mainFrame &&
      frame.url === current.webContents.getURL()
    )
  }

  const onEvent = (event: DictationHudEvent): void => {
    if (event.type === 'ready') loaded = true
    for (const listener of [...listeners]) {
      try {
        listener(event)
      } catch {
        /* a listener's failure must not reach the page */
      }
    }
    if (event.type === 'ready') flush()
  }
  const unregister = registerDictationHudIpc({ trusted, onEvent })

  const flush = (): void => {
    const current = win
    if (!current || current.isDestroyed() || !loaded) return
    for (const command of pending.splice(0)) current.webContents.send(DICTATION_HUD_IPC.command, command)
  }

  /** Bottom centre of the target display's work area, then held wholly inside one display (F11). */
  const placedRect = (): ReturnType<typeof clampToDisplays> => {
    // The display's work area, not a hit test of the pointer against work areas: a pointer in the menu bar or
    // over the taskbar is outside every work area and used to fall back to the first (primary) display.
    const area = opts.workArea?.() ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const rect = hudPlacement([area], { x: area.x, y: area.y })
    const home = screen.getDisplayMatching(rect)
    return clampToDisplays(rect, screen.getAllDisplays(), home)
  }

  const place = (current: BrowserWindow): void => {
    placeWindowOn(current, placedRect(), platform)
  }

  const setThrottle = (current: BrowserWindow, live: boolean): void => {
    try {
      current.webContents.setBackgroundThrottling?.(hudBackgroundThrottleAllowed(live))
    } catch {
      /* headless */
    }
  }

  const create = (live: boolean): void => {
    if (disposed || (win && !win.isDestroyed())) return
    loaded = false
    const ses = session.fromPartition(PARTITION)
    // Audio for this window, while a dictation holds the host. Nothing else is ever granted.
    ses.setPermissionRequestHandler((contents, permission, callback, details) => {
      const media = details as Electron.MediaAccessPermissionRequest
      const audioOnly =
        Array.isArray(media.mediaTypes) && media.mediaTypes.length > 0 && media.mediaTypes.every((t) => t === 'audio')
      callback(
        permission === 'media' &&
          audioOnly &&
          contents === win?.webContents &&
          media.isMainFrame === true &&
          opts.micWanted()
      )
    })
    ses.setPermissionCheckHandler(
      (contents, permission, _origin, details) =>
        permission === 'media' && details.mediaType === 'audio' && contents === win?.webContents
    )
    // Born at the final rect. Omitting x/y lets Electron centre a hidden window, and on macOS
    // setVisibleOnAllWorkspaces then shows that centred pill on the primary display.
    let at: { x?: number; y?: number; width: number; height: number } = { ...HUD_WINDOW_SIZE }
    try {
      at = placedRect()
    } catch {
      /* screen not ready: show() places the window before anything can reveal it */
    }
    const created = new BrowserWindow({
      ...hudWindowSpec(platform),
      ...at,
      title: 'Métis',
      webPreferences: {
        preload: opts.preload,
        partition: PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        devTools: devToolsEnabled(),
        webSecurity: true,
        // The page must keep capturing and drawing the meter while it is hidden or behind another app.
        backgroundThrottling: false
      }
    })
    win = created
    created.setAlwaysOnTop(
      true,
      HUD_ALWAYS_ON_TOP_LEVEL,
      windowPolicy('dictation-hud').relativeLevel ?? 0
    )
    created.setIgnoreMouseEvents(true)
    created.setFocusable(false)
    created.setContentProtection(true)
    created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    created.webContents.on('will-navigate', (event) => event.preventDefault())
    created.webContents.on('render-process-gone', () => {
      loaded = false
      opts.warn?.('dictation HUD renderer gone')
    })
    created.on('closed', () => {
      if (win === created) win = null
      loaded = false
    })
    // A display added, removed or resized while the HUD is up moves it onto a display that is still there.
    if (!stopWatchingScreen) {
      const follow = (): void => {
        if (win && !win.isDestroyed() && win.isVisible()) place(win)
      }
      screen.on('display-added', follow)
      screen.on('display-removed', follow)
      screen.on('display-metrics-changed', follow)
      stopWatchingScreen = () => {
        screen.removeListener('display-added', follow)
        screen.removeListener('display-removed', follow)
        screen.removeListener('display-metrics-changed', follow)
        stopWatchingScreen = null
      }
    }
    setThrottle(created, live)
    if (opts.devUrl) void created.loadURL(opts.devUrl)
    else void created.loadFile(opts.file)
  }

  return {
    prepare() {
      if (hudKeepsWarmRenderer()) create(false)
    },
    ready: () => Boolean(win && !win.isDestroyed() && loaded),
    send(command) {
      const alive = Boolean(win && !win.isDestroyed())
      const live = LIVE_HUD_COMMANDS.has(command.type)
      if (!alive && !live && !hudKeepsWarmRenderer()) {
        if (command.type === 'cues') {
          pending.push(command)
          if (pending.length > 16) pending.splice(0, pending.length - 16)
        }
        return
      }
      create(live)
      if (win && !win.isDestroyed()) setThrottle(win, live || win.isVisible())
      if (!loaded) {
        const next = commandsWaitingForHud(pending, command)
        pending.splice(0, pending.length, ...next)
        return
      }
      pending.push(command)
      // A loaded page that falls behind must not hoard commands: only the newest few matter.
      if (pending.length > 16) pending.splice(0, pending.length - 16)
      flush()
    },
    show() {
      create(true)
      const current = win
      if (!current || current.isDestroyed()) return
      place(current)
      setThrottle(current, true)
      current.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
      current.showInactive()
      setThrottle(current, true)
      // A hidden HWND still uses the primary DPI, so the pre-show size is wrong on another scale.
      if (platform === 'win32' && !current.isDestroyed()) place(current)
    },
    hide() {
      if (!win || win.isDestroyed()) return
      if (hudKeepsWarmRenderer()) {
        setThrottle(win, false)
        if (win.isVisible()) win.hide()
        return
      }
      const current = win
      win = null
      loaded = false
      pending.length = 0
      stopWatchingScreen?.()
      current.destroy()
    },
    onEvent(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    dispose() {
      if (disposed) return
      disposed = true
      unregister()
      stopWatchingScreen?.()
      listeners.clear()
      pending.length = 0
      if (win && !win.isDestroyed()) win.destroy()
      win = null
    }
  }
}
