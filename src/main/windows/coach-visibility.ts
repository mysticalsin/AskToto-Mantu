/**
 * Overlay-visibility and session-teardown hooks for the coach window, re-exported for index.ts.
 * index.ts never registers coach IPC (coach-edge-handoff.test.ts); it only tells the existing coach
 * window to follow the overlay (hide with it, show with it) and to end with the session.
 */
export { revokeCoachSurface, setCoachOverlayVisible } from '../ipc/coach-edge-ipc'
