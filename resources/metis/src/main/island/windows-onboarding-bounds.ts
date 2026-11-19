/** Same shape as island/geometry.ts Rect; kept local so this module is not on an import cycle. */
interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Windows first run (owner report 2026-11-19: the welcome covered the whole screen and the taskbar, so it could not be
 * minimized or switched away from). A centred window inside the work area: the taskbar stays visible, the window's own
 * taskbar button minimizes it, and other apps stay one click away. macOS keeps the edge-to-edge stage above.
 */
export function windowsOnboardingBounds(workArea: Rect): Rect {
  const width = Math.min(workArea.width, Math.max(960, Math.round(workArea.width * 0.86)))
  const height = Math.min(workArea.height, Math.max(640, Math.round(workArea.height * 0.9)))
  return {
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    width,
    height
  }
}
