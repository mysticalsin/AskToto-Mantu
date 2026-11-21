import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  WINDOW_USER_VISIBLE_CHANNEL,
  initialLifecycle,
  reduceLifecycle,
  visibilityProbe,
  type Observation,
  type Rect
} from '@shared/window-visibility'
import { reassertWindowOnAllWorkspaces, type WorkspacePinnedWindow } from '../overlay-workspace-pinning'

export { collapseMayProceed } from '@shared/window-visibility'

export interface PresentableWindow extends WorkspacePinnedWindow {
  isDestroyed?: () => boolean
  getOpacity?: () => number
  getBounds: () => Rect
  setAlwaysOnTop: (on: boolean, level: 'screen-saver') => void
  setBounds?: (bounds: Rect) => void
  moveTop?: () => void
  webContents?: {
    send?: (channel: string, payload: boolean) => void
    on?: (event: 'did-finish-load', listener: () => void) => void
  }
}

export interface PresentScreen {
  getCursorScreenPoint(): { x: number; y: number }
  getDisplayNearestPoint(point: { x: number; y: number }): { bounds: Rect }
}

export interface PresentContext {
  platform: NodeJS.Platform
  screen: PresentScreen
  userData: string
  contentProtected: boolean
  now?: () => number
}

const loadBound = new WeakSet<object>()

export function presentContextFrom(
  screen: PresentScreen,
  userData: string,
  platform: NodeJS.Platform,
  contentProtected: boolean
): PresentContext {
  return { screen, userData, platform, contentProtected }
}

function publish(win: PresentableWindow, userVisible: boolean): void {
  try {
    win.webContents?.send?.(WINDOW_USER_VISIBLE_CHANNEL, userVisible)
  } catch {
    /* the page is not ready yet; did-finish-load sends it again */
  }
}

/** Claim the overlay on the active display and record a probe that does not need a screenshot. */
export function presentOverlayWindow(win: PresentableWindow, ctx: PresentContext): void {
  if (win.isDestroyed?.()) return
  const bounds = win.getBounds()
  const opacity = win.getOpacity?.() ?? 1
  const visible = win.isVisible?.() ?? true
  const hairline = bounds.width <= 8 && bounds.height <= 2 && opacity <= 0
  const observation: Observation = {
    hasWindow: true,
    isVisible: visible,
    opacity,
    bounds,
    activeDisplay: ctx.screen.getDisplayNearestPoint(ctx.screen.getCursorScreenPoint()).bounds,
    onCurrentSpace: false,
    contentProtected: ctx.contentProtected,
    intentionalHairline: hairline
  }
  const reduced = reduceLifecycle(initialLifecycle, {
    type: 'boot',
    at: ctx.now?.() ?? Date.now(),
    observation
  })
  win.setAlwaysOnTop(true, 'screen-saver')
  if (reduced.commands.some((command) => command.type === 'pin-all-spaces')) {
    reassertWindowOnAllWorkspaces(win, ctx.platform)
  }
  for (const command of reduced.commands) {
    if (command.type === 'place') win.setBounds?.(command.bounds)
  }
  try {
    win.moveTop?.()
  } catch {
    /* headless */
  }
  const published = reduced.commands.find((command) => command.type === 'publish')
  const userVisible = published?.type === 'publish' ? published.userVisible : false
  const probe = visibilityProbe(
    {
      ...observation,
      onCurrentSpace: reduced.state.pinned && !hairline,
      isVisible: visible || userVisible
    },
    reduced.state.pinned
  )
  const written = {
    ...probe,
    userVisible,
    contentProtected: ctx.contentProtected,
    screenshotReliable: !ctx.contentProtected
  }
  publish(win, userVisible)
  if (win.webContents && !loadBound.has(win.webContents)) {
    loadBound.add(win.webContents)
    win.webContents.on?.('did-finish-load', () => publish(win, userVisible))
  }
  if (!visible && win.once) {
    win.once('show', () => presentOverlayWindow(win, ctx))
  }
  try {
    const dir = join(ctx.userData, 'logs')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'window-visibility.json'), `${JSON.stringify(written)}\n`)
  } catch {
    /* the probe is best-effort and must not block showing the window */
  }
}
