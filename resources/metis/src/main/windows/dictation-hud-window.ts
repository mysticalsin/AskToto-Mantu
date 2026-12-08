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
import {
  DICTATION_HUD_IPC,
  hudLevel,
  type DictationHudCommand,
  type DictationHudEvent,
  type DictationHudPresentation
} from '@shared/dictation-hud'
import { registerDictationHudIpc } from '../ipc/dictation-hud-ipc'
import { devToolsEnabled } from '../dev-env'
import {
  HUD_ALWAYS_ON_TOP_LEVEL,
  HUD_WINDOW_SIZE,
  hudPlacement,
  hudPlacementForStyle,
  hudWindowSpec,
  type CaretRect,
  type HudPlacementOptions
} from '../features/dictation-capture/hud-geometry'
import { clampToDisplays } from '@shared/display-target'
import { windowPolicy } from '@shared/window-layering'
import { placeWindowOn } from '../display-target'
import type { HudPort } from '../features/dictation-capture/capture-host'
import { hudBackgroundThrottleAllowed, hudKeepsWarmRenderer } from '../lifecycle/idle-chromium'
import { createMenuBarActivityController, type MenuBarActivityController } from '../tray/menu-bar-activity'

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
  /** Optional display ID pin (from `voiceActions.dictation.hudDisplayId`). */
  displayId?(): string | null
  /** Optional placement context (style, glassSize, edgeSide, caretRect, fieldRect). */
  placementOptions?(): Partial<HudPlacementOptions>
  /** Optional live menu bar activity glyph controller (macOS). */
  menuBarActivity?: MenuBarActivityController
  warn?(message: string): void
}

export interface HudPresentationConfig {
  readonly presentation?: DictationHudPresentation
  readonly displayId?: string | null
  readonly placementOptions?: Partial<HudPlacementOptions>
  readonly menuBarActivityGlyph?: boolean
}

export interface DictationHudWindow extends HudPort {
  /** Warm the hidden window only when METIS_PERF_IDLE_HUD_OFF is exactly `1`. Otherwise the first show creates it. */
  prepare(): void
  /** Update presentation, display pin, placement options, and menu bar glyph live without spawning an idle window. */
  configurePresentation(config: HudPresentationConfig): void
  /** Update the latest caret/field rect hint for Caret Dot placement. */
  setCaretAnchor?(caretRect: CaretRect | null, fieldRect?: CaretRect | null): void
}

const LIVE_HUD_COMMANDS = new Set(['arm', 'open', 'seal', 'cancel', 'view', 'whisper', 'pasteHint', 'meetingDock', 'previewPulse'])
const CACHED_IDLE_COMMANDS = new Set(['cues', 'presentation'])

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

/** Top-center camera notch drop-down HUD dimensions (10th dictation indicator). */
export const NOTCH_HUD_WINDOW_SIZE = { width: 248, height: 52 } as const

/** Pure top-center flush geometry for the Top Notch drop-down dictation indicator. */
export function notchHudPlacement(
  area: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  displayBounds?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null
): { x: number; y: number; width: number; height: number } {
  const host = displayBounds ?? area
  const width = Math.min(NOTCH_HUD_WINDOW_SIZE.width, host.width)
  const height = Math.min(NOTCH_HUD_WINDOW_SIZE.height, host.height)
  const x = Math.round(host.x + (host.width - width) / 2)
  const y = host.y
  return { x, y, width, height }
}

export function createDictationHudWindow(opts: DictationHudWindowOptions): DictationHudWindow {
  const platform = opts.platform ?? process.platform
  let win: BrowserWindow | null = null
  let loaded = false
  let disposed = false
  let stopWatchingScreen: (() => void) | null = null
  const pending: DictationHudCommand[] = []
  const listeners = new Set<(event: DictationHudEvent) => void>()
  let lastPresentation: DictationHudPresentation | null = null
  let liveDisplayId: string | null | undefined = undefined
  let livePlacementOptions: Partial<HudPlacementOptions> = {}
  let lastCaretRect: CaretRect | null = null
  let lastFieldRect: CaretRect | null = null
  let dockActive = false
  let notchEarsActive = false
  let whisperActive = false
  const activity = opts.menuBarActivity ?? createMenuBarActivityController({ platform, enabled: false })

  const syncMouseEvents = (current: BrowserWindow | null): void => {
    if (!current || current.isDestroyed()) return
    const interactive = dockActive || whisperActive
    current.setIgnoreMouseEvents(!interactive)
  }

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
    if (event.type === 'frame') activity.pushLevel(hudLevel(event.samples))
    for (const listener of [...listeners]) {
      try {
        listener(event)
      } catch {
        /* a listener's failure must not reach the page */
      }
    }
    if (event.type === 'ready') flush(true)
  }
  const unregister = registerDictationHudIpc({ trusted, onEvent })

  const flush = (replayPresentation = false): void => {
    const current = win
    if (!current || current.isDestroyed() || !loaded) return
    const queued = pending.splice(0)
    if (replayPresentation && lastPresentation && !queued.some((c) => c.type === 'presentation')) {
      current.webContents.send(DICTATION_HUD_IPC.command, {
        type: 'presentation',
        presentation: lastPresentation
      })
    }
    for (const command of queued) current.webContents.send(DICTATION_HUD_IPC.command, command)
  }

  /** Target display's work area (pinned display ID > opts.workArea > cursor display), clamped inside one display (F11). */
  const placedRect = (): ReturnType<typeof clampToDisplays> => {
    const displays = screen.getAllDisplays()
    const pinnedId = liveDisplayId !== undefined ? liveDisplayId : (opts.displayId?.() ?? null)
    const pinnedDisplay = pinnedId ? displays.find((d) => String(d.id) === pinnedId) : undefined
    const anchor = lastCaretRect ?? lastFieldRect
    const anchorDisplay =
      !pinnedDisplay && anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y) && anchor.height > 0
        ? screen.getDisplayMatching({
            x: Math.round(anchor.x),
            y: Math.round(anchor.y),
            width: Math.max(1, Math.round(anchor.width)),
            height: Math.max(1, Math.round(anchor.height))
          })
        : undefined
    const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const activeDisplay = pinnedDisplay ?? (opts.workArea ? undefined : anchorDisplay) ?? cursorDisplay
    const area = pinnedDisplay?.workArea ?? opts.workArea?.() ?? activeDisplay.workArea
    const displayBounds = pinnedDisplay?.bounds ?? (opts.workArea ? null : activeDisplay.bounds)
    const scaleFactor = pinnedDisplay?.scaleFactor ?? activeDisplay.scaleFactor ?? 1
    const extra = { ...opts.placementOptions?.(), ...livePlacementOptions }
    const style = extra?.style ?? lastPresentation?.style
    const earsOn = notchEarsActive || Boolean(extra?.meetingNotchEarsActive)
    const notchDropActive = !earsOn && !dockActive && style === 'notch'
    const useExtended = Boolean(
      earsOn || dockActive || (style && style !== 'pill') || extra?.caretRect || lastCaretRect || extra?.magneticOffset
    )
    const rect = notchDropActive
      ? notchHudPlacement(area, displayBounds)
      : useExtended
        ? hudPlacementForStyle([area], { x: area.x, y: area.y }, {
            style,
            pillLayout: extra?.pillLayout ?? lastPresentation?.pillLayout,
            glassSize: extra?.glassSize ?? lastPresentation?.glassSize,
            edgeSide: extra?.edgeSide ?? lastPresentation?.edgeSide,
            caretRect: extra?.caretRect ?? lastCaretRect,
            fieldRect: extra?.fieldRect ?? lastFieldRect,
            scaleFactor,
            platform,
            magneticOffset: extra?.magneticOffset,
            meetingDockActive: dockActive || extra?.meetingDockActive,
            meetingNotchEarsActive: earsOn,
            displayBounds
          })
        : hudPlacement([area], { x: area.x, y: area.y })
    const home = screen.getDisplayMatching(rect)
    return clampToDisplays(rect, displays, home, earsOn || notchDropActive ? 'bounds' : 'workArea')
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
    configurePresentation(config) {
      if ('displayId' in config) liveDisplayId = config.displayId ?? null
      if (config.placementOptions) livePlacementOptions = { ...livePlacementOptions, ...config.placementOptions }
      if (typeof config.menuBarActivityGlyph === 'boolean') activity.setEnabled(config.menuBarActivityGlyph)
      if (config.presentation) {
        lastPresentation = config.presentation
        if (win && !win.isDestroyed()) {
          if (loaded) {
            win.webContents.send(DICTATION_HUD_IPC.command, {
              type: 'presentation',
              presentation: config.presentation
            })
          }
          if (win.isVisible()) place(win)
        }
      } else if (win && !win.isDestroyed() && win.isVisible()) {
        place(win)
      }
    },
    setCaretAnchor(caretRect, fieldRect = null) {
      lastCaretRect = caretRect
      lastFieldRect = fieldRect
      const style = lastPresentation?.style
      if (win && !win.isDestroyed() && win.isVisible() && (style === 'caret' || style === 'pip')) {
        place(win)
      }
    },
    ready: () => Boolean(win && !win.isDestroyed() && loaded),
    send(command) {
      if (command.type === 'presentation') {
        lastPresentation = command.presentation
        if (command.presentation.notchEars !== undefined) {
          notchEarsActive = Boolean(command.presentation.notchEars?.active)
        }
        if (win && !win.isDestroyed() && win.isVisible()) place(win)
      } else if (command.type === 'meetingDock') {
        dockActive = Boolean(command.dock?.active)
        if (dockActive) activity.setState('meeting')
        else activity.reset()
        syncMouseEvents(win)
        if (win && !win.isDestroyed() && win.isVisible()) place(win)
      } else if (command.type === 'notchEars') {
        notchEarsActive = Boolean(command.notchEars?.active)
        if (notchEarsActive) activity.setState('meeting')
        else if (!dockActive) activity.reset()
        if (win && !win.isDestroyed() && win.isVisible()) place(win)
      } else if (command.type === 'whisper') {
        whisperActive = command.whisper !== null
        syncMouseEvents(win)
      } else if (command.type === 'view') {
        if (command.view.state === 'listening' || command.view.state === 'starting') activity.setState('listening')
        else if (command.view.state === 'thinking' || command.view.state === 'inserting') activity.setState('processing')
        else if (command.view.state === 'failed') activity.setState('error')
        else activity.reset()
      }
      const alive = Boolean(win && !win.isDestroyed())
      const live =
        LIVE_HUD_COMMANDS.has(command.type) ||
        (command.type === 'notchEars' && Boolean(command.notchEars?.active))
      if (!alive && !live && !hudKeepsWarmRenderer()) {
        if (CACHED_IDLE_COMMANDS.has(command.type)) {
          pending.push(command)
          if (pending.length > 16) pending.splice(0, pending.length - 16)
        }
        return
      }
      create(live)
      syncMouseEvents(win)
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
      activity.reset()
      dockActive = false
      notchEarsActive = false
      whisperActive = false
      if (!win || win.isDestroyed()) return
      if (hudKeepsWarmRenderer()) {
        win.setIgnoreMouseEvents(true)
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
      activity.reset()
      unregister()
      stopWatchingScreen?.()
      listeners.clear()
      pending.length = 0
      if (win && !win.isDestroyed()) win.destroy()
      win = null
    }
  }
}
