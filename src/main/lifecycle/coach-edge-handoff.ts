/**
 * Second-instance handoff for the coach-edge window.
 *
 * The coach window is created by its own module. This path only raises one that
 * is already visible, after the main window is focused. It never creates, shows,
 * focuses, or resizes a window, so a missing coach is a no-op and a hidden coach
 * stays hidden (showing it would open the hover drawer).
 */

/** Title of the coach-edge BrowserWindow. The handoff matches it; it does not construct that window. */
export const COACH_EDGE_WINDOW_TITLE = 'Métis Coach'

export interface CoachEdgeHandoffWindow {
  isDestroyed(): boolean
  isVisible(): boolean
  getTitle(): string
  moveTop(): void
}

export function handoffCoachEdge(windows: readonly CoachEdgeHandoffWindow[]): void {
  for (const window of windows) {
    try {
      if (window.isDestroyed()) continue
      if (window.getTitle() !== COACH_EDGE_WINDOW_TITLE) continue
      if (!window.isVisible()) continue
      window.moveTop()
    } catch {
      // A destroyed or headless window stays out of the handoff.
    }
  }
}
