import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BootStage } from './infra/observability/projection'

/** The slice of BrowserWindow the tray scheduler reads. */
export interface TrayGateWindow {
  isDestroyed(): boolean
  once(event: 'ready-to-show', listener: () => void): unknown
  webContents: {
    isLoading(): boolean
    getURL(): string
    once(event: 'did-finish-load', listener: () => void): unknown
  }
}

const FALLBACK_MS = 5000

/** Ends the current main-thread task so the next boot step starts in a new one. */
export const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

/** M2-0422: the tray is not needed to paint, so it is built in its own task after the window's first paint.
 *  If the window never came up (createWindow threw) the tray is the user's only Show/Quit path, so it is built
 *  at once; a paint that never reports is covered by a bounded fallback timer. `buildTray` runs at most once. */
export function scheduleTrayAfterFirstPaint(win: TrayGateWindow | null | undefined, buildTray: () => void): void {
  if (!win || win.isDestroyed()) {
    buildTray()
    return
  }
  let started = false
  const start = (): void => {
    if (started) return
    started = true
    setImmediate(buildTray)
  }
  // A timer callback already starts a task of its own, so the fallback builds the tray directly.
  const startFromTimer = (): void => {
    if (started) return
    started = true
    buildTray()
  }
  // The exclusive-onboarding hoist can have created the window (and painted it) before this runs.
  if (!win.webContents.isLoading() && win.webContents.getURL() !== '') {
    start()
    return
  }
  win.once('ready-to-show', start)
  win.webContents.once('did-finish-load', start)
  setTimeout(startFromTimer, FALLBACK_MS).unref?.()
}

export interface TrayStages<Icon, Menu = unknown> {
  /** Produces the sized tray image with the build's phase timer; the decode must not run as one long main-thread task. */
  loadIcon(time: TrayPhaseTimer): Promise<Icon>
  /** Constructs the native tray item from the loaded image, and nothing else. */
  create(icon: Icon): void
  /** Gives the created item its title, tooltip and click handler; receives the loaded image. */
  decorate(icon: Icon): void
  /** Builds the context menu handed to `attachMenu`. */
  buildMenu(): Menu
  /** Attaches the menu `buildMenu` built. */
  attachMenu(menu: Menu): void
  /** Times one stage (the boot phase trace), so a slow stage is named on its own. */
  time: TrayPhaseTimer
  fail(error: unknown): void
}

/** M2-0031, M2-0517: every tray stage (image load, native item, its decoration, the menu build, the menu attach)
 *  runs in a main-thread task of its own, so no single task holds two of them together. A failure in any stage is
 *  reported once through `fail` and ends the build; a tray already created stays usable. */
export async function buildTrayInStages<Icon, Menu = unknown>(stages: TrayStages<Icon, Menu>): Promise<void> {
  try {
    const icon = await stages.loadIcon(stages.time)
    await yieldToEventLoop()
    stages.time('createTray.newTray', () => stages.create(icon))
    await yieldToEventLoop()
    stages.time('createTray.decorate', () => stages.decorate(icon))
    await yieldToEventLoop()
    const menu = stages.time('createTray.buildMenu', () => stages.buildMenu())
    await yieldToEventLoop()
    stages.time('createTray.attachMenu', () => stages.attachMenu(menu))
  } catch (error) {
    stages.fail(error)
  }
}

/** Returns a starter that ignores every call while a previous run is still in flight, so a second createTray
 *  during a staged build cannot add a duplicate status item. A settled run (fulfilled or rejected) frees it. */
export function createSingleFlight(): (run: () => Promise<void>) => void {
  let inFlight = false
  return (run) => {
    if (inFlight) return
    inFlight = true
    void run()
      .catch(() => undefined)
      .finally(() => {
        inFlight = false
      })
  }
}

/** The tray's listen item names the action it performs now, not both ("Listen / Stop listening"). */
export function trayListenBase(listening: boolean): string {
  return listening ? 'Stop Listening' : 'Start Listening'
}

/** The tray menu's label for an Electron accelerator. Windows and Linux use the same words as Settings.
 *  macOS uses modifier symbols with no separators. An unbound shortcut ('') gives ''. */
export function formatTrayAccelerator(accelerator: string, platform: NodeJS.Platform): string {
  if (!accelerator) return ''
  if (platform === 'linux') {
    return accelerator
      .replace(/CommandOrControl/g, 'Ctrl')
      .replace(/CmdOrCtrl/g, 'Ctrl')
      .replace(/Command/g, 'Ctrl')
      .replace(/Meta/g, 'Super')
      .replace(/Super/g, 'Super')
      .replace(/Control/g, 'Ctrl')
      .replace(/Return/g, 'Enter')
  }
  if (platform === 'win32') {
    return accelerator
      .replace(/CommandOrControl|CmdOrCtrl|Control/g, 'Ctrl')
      .replace(/Command|Meta|Super/g, 'Win')
      .replace(/Return/g, 'Enter')
  }
  return accelerator
    .replace(/CommandOrControl|CmdOrCtrl|Command|Meta/g, '⌘')
    .replace(/Shift/g, '⇧')
    .replace(/Alt/g, '⌥')
    .replace(/Control/g, 'Ctrl')
    .replace(/Return/g, '↵')
    .replace(/\+/g, '')
}

/** Settings stays a plain menu title on macOS and Windows, where the accelerator is drawn by the OS. */
export function traySettingsLabel(platform: NodeJS.Platform): string {
  if (platform !== 'linux') return 'Settings…'
  const keys = formatTrayAccelerator('CommandOrControl+,', platform)
  return keys ? `Settings…  (${keys})` : 'Settings…'
}

/** Linux has no accelerator group for this menu item, so the shortcut is only in the label. */
export function traySettingsAccelerator(platform: NodeJS.Platform): string | undefined {
  return platform === 'linux' ? undefined : 'CommandOrControl+,'
}

export interface TraySize {
  width: number
  height: number
}

/** The slice of Electron's NativeImage the tray icon loader uses. */
export interface TrayIconImage<I> {
  isEmpty(): boolean
  resize(size: TraySize): I
}

/** The slice of Electron's nativeImage module the tray icon loader uses. */
export interface TrayImageLoader<I extends TrayIconImage<I>> {
  createThumbnailFromPath(path: string, size: TraySize): Promise<I>
  createFromPath(path: string): I
}

/** Times one synchronous step of the tray build under its boot stage label. */
export type TrayPhaseTimer = <T>(label: BootStage, fn: () => T) => T
const untimed: TrayPhaseTimer = (_label, fn) => fn()

export const TRAY_ICON_SIZE: TraySize = { width: 18, height: 18 }
/** Bound on the off-thread thumbnail; past it the icon is decoded in-process so the tray still appears. */
export const TRAY_THUMBNAIL_TIMEOUT_MS = 2000

/** The 18 px tray image. The bundled icon is a 1024² PNG whose in-process decode and resize held the main thread
 *  for hundreds of ms, so on macOS it is decoded off the main thread by the system thumbnailer; elsewhere, or if
 *  the thumbnailer fails, returns an empty image or does not answer in time, it falls back to the in-process decode. */
export async function loadTrayIcon<I extends TrayIconImage<I>>(
  images: TrayImageLoader<I>,
  iconPath: string,
  platform: NodeJS.Platform,
  time: TrayPhaseTimer = untimed
): Promise<I> {
  if (platform === 'darwin') {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const thumbnail = await Promise.race([
        images.createThumbnailFromPath(iconPath, TRAY_ICON_SIZE),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), TRAY_THUMBNAIL_TIMEOUT_MS)
        })
      ])
      if (thumbnail && !thumbnail.isEmpty()) return thumbnail
    } catch {
      /* fall back to the in-process decode below */
    } finally {
      clearTimeout(timer)
    }
  }
  return time('createTray.loadIcon.fallback', () => {
    const img = images.createFromPath(iconPath)
    return img.isEmpty() ? img : img.resize(TRAY_ICON_SIZE)
  })
}

/** The tray images built from the app icon at build time (scripts/make-tray-icons.mjs) and the icon itself. */
export interface TrayIconPaths {
  /** 18 px image; its 36 px `@2x` sibling beside it is loaded as the image's 2x representation. */
  presized: string
  /** The 1024² app icon, decoded and resized only when the pre-sized image is missing or unreadable. */
  fullSize: string
}

/** The tray image paths inside a resources directory (the packaged app's, or build/ in development). */
export function trayIconPaths(resourcesDir: string): TrayIconPaths {
  return { presized: join(resourcesDir, 'tray', 'tray.png'), fullSize: join(resourcesDir, 'icon.png') }
}

/** The `@2x` sibling of a PNG path, as Electron names it (`tray.png` → `tray@2x.png`). */
export function hiDpiSiblingPath(path: string): string {
  return path.replace(/\.png$/, '@2x.png')
}

/** The slice of Electron's NativeImage the buffer-built tray image uses. */
export interface TrayBufferImage<I> extends TrayIconImage<I> {
  addRepresentation(options: { scaleFactor: number; buffer: Buffer }): void
}

/** The slice of Electron's nativeImage module the pre-sized tray icon loader uses. */
export interface TrayBufferImageLoader<I extends TrayBufferImage<I>> extends TrayImageLoader<I> {
  createFromBuffer(buffer: Buffer, options: { scaleFactor: number }): I
}

/** Reads a whole file; the default (fs.promises) reads on the libuv thread pool, not the main thread. */
export type TrayFileReader = (path: string) => Promise<Buffer>

/** The tray image on every platform. The pre-sized image and its `@2x` sibling are read off the main thread, then
 *  built from those buffers as the 1x and 2x representations: the image `createFromPath` gave (neither file name
 *  ends in `Template`, so it is not a template image either way), with nothing resized or rasterized. Only that
 *  build is timed, as 'createTray.loadIcon'. A missing `@2x` leaves the 1x image; a missing or empty 1x image
 *  falls back to `loadTrayIcon` on the full-size icon. */
export async function loadPresizedTrayIcon<I extends TrayBufferImage<I>>(
  images: TrayBufferImageLoader<I>,
  paths: TrayIconPaths,
  platform: NodeJS.Platform,
  time: TrayPhaseTimer = untimed,
  read: TrayFileReader = readFile
): Promise<I> {
  const [oneX, twoX] = await Promise.all(
    [paths.presized, hiDpiSiblingPath(paths.presized)].map((path) => read(path).catch(() => null))
  )
  const presized = time('createTray.loadIcon', () => {
    if (!oneX) return null
    const img = images.createFromBuffer(oneX, { scaleFactor: 1 })
    if (twoX && !img.isEmpty()) img.addRepresentation({ scaleFactor: 2, buffer: twoX })
    return img
  })
  if (presized && !presized.isEmpty()) return presized
  return loadTrayIcon(images, paths.fullSize, platform, time)
}
