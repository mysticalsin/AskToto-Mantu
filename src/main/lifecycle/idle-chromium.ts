/**
 * Chromium baseline for idle windows.
 *
 * A hidden or minimized page may throttle timers and animation frames. A shown page stays live so
 * typing and the resting orb are not frozen. A key, click, or wheel lifts the throttle at once.
 * Pointer moves do not: the overlay sits under the cursor. `METIS_PERF_CHROMIUM_IDLE_OFF=1` keeps
 * the old always-off throttle. Exact value `1` only.
 *
 * The dictation HUD uses the same switch. `METIS_PERF_IDLE_HUD_OFF=1` keeps that window loaded
 * while it is hidden. Exact value `1` only.
 */

export const CHROMIUM_IDLE_OFF_ENV = 'METIS_PERF_CHROMIUM_IDLE_OFF'
export const HUD_IDLE_OFF_ENV = 'METIS_PERF_IDLE_HUD_OFF'

type Env = Record<string, string | undefined> | NodeJS.ProcessEnv

export function chromiumIdleOff(env: Env = process.env): boolean {
  return env[CHROMIUM_IDLE_OFF_ENV] === '1'
}

export function hudKeepsWarmRenderer(env: Env = process.env): boolean {
  return env[HUD_IDLE_OFF_ENV] === '1'
}

/** True when this input should wake a throttled page. Pointer motion does not. */
export function inputLiftsBackgroundThrottle(type: string | undefined): boolean {
  return type === 'keyDown' || type === 'mouseDown' || type === 'mouseWheel'
}

/**
 * Electron's flag means "throttling is allowed", not "throttle now".
 * Hidden or minimized pages allow it. A shown page, a live lift, or the kill switch does not.
 */
export function backgroundThrottleAllowed(input: {
  visible: boolean
  minimized: boolean
  killSwitch: boolean
  lifting: boolean
}): boolean {
  if (input.killSwitch || input.lifting) return false
  return !input.visible || input.minimized
}

/** A live dictation must not throttle, even while the pill is still hidden behind another app. */
export function hudBackgroundThrottleAllowed(live: boolean, env: Env = process.env): boolean {
  if (chromiumIdleOff(env) || live) return false
  return true
}

export interface IdleChromiumWindow {
  isDestroyed(): boolean
  isVisible(): boolean
  isMinimized(): boolean
  on(event: 'show' | 'hide' | 'minimize' | 'restore', listener: () => void): unknown
  webContents: {
    isDestroyed(): boolean
    setBackgroundThrottling?(allowed: boolean): void
    on(event: 'before-input-event', listener: (event: unknown, input: { type?: string }) => void): unknown
  }
}

export function applyBackgroundThrottle(
  win: IdleChromiumWindow,
  lifting: boolean,
  env: Env = process.env
): void {
  if (win.isDestroyed() || win.webContents.isDestroyed()) return
  const allowed = backgroundThrottleAllowed({
    visible: win.isVisible(),
    minimized: win.isMinimized(),
    killSwitch: chromiumIdleOff(env),
    lifting
  })
  try {
    win.webContents.setBackgroundThrottling?.(allowed)
  } catch {
    /* headless or a fake window with no throttle setter */
  }
}

/** Follow show, hide, minimize, restore, and real input. One binding per window. */
export function bindIdleChromiumSurface(win: IdleChromiumWindow, env: Env = process.env): void {
  let lifting = false
  const sync = (inputType?: string): void => {
    if (inputType !== undefined) {
      if (!inputLiftsBackgroundThrottle(inputType)) return
      lifting = true
    } else if (!win.isVisible() || win.isMinimized()) {
      lifting = false
    }
    applyBackgroundThrottle(win, lifting, env)
  }
  for (const event of ['show', 'hide', 'minimize', 'restore'] as const) win.on(event, () => sync())
  win.webContents.on('before-input-event', (_event, input) => sync(input?.type ?? ''))
  sync()
}
