/** The window events the latch listens to. */
export interface DismissalSource {
  on(event: 'hide' | 'minimize' | 'resize' | 'move', listener: () => void): unknown
}

/**
 * The one latch for a countdown the owner dismissed: any transition of the overlay window to not shown calls
 * `dismissed` the moment it happens, so a hide followed by a reveal between two 1 s checks is still seen.
 * A hide or a minimize is the transition itself. A park or the collapse to the pill keeps the window visible and
 * moves or resizes it, so those events sample `rested`.
 */
export function latchOverlayDismissal(
  _win: DismissalSource,
  _deps: { rested: () => boolean; dismissed: () => void }
): void {
  // wired in the fix
}
