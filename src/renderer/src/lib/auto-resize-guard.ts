/**
 * Decides whether useAutoResize should push a new height/width IPC to main.
 *
 * When main drops an earlier resize (for example while parked in Hide at 8x2)
 * and later restores the bar at a shorter default height (84px), lastSentHeight
 * can equal the measured height even though window.innerHeight is clipping the
 * bottom row of controls. Bypassing stale dedup once per clipped viewport height
 * heals the window immediately without risking an infinite loop if the OS clamps
 * window height on a small display.
 */
export function shouldPushAutoResize(
  height: number,
  width: number | undefined,
  lastSentHeight: number,
  lastSentWidth: number,
  viewportHeight: number,
  lastHealViewportHeight: number
): { push: boolean; clipped: boolean } {
  const clipped = viewportHeight > 20 && viewportHeight < height && viewportHeight !== lastHealViewportHeight
  return {
    push: clipped || height !== lastSentHeight || (width !== undefined && width !== lastSentWidth),
    clipped
  }
}
