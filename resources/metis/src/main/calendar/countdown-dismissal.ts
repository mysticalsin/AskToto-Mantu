/** The window events the latch listens to. */
export interface DismissalSource {
  on(event: 'hide' | 'minimize' | 'resize' | 'move', listener: () => void): unknown
}

/**
 * The one latch for a countdown the owner dismissed: any transition of the overlay window to not shown calls
 * `dismissed` the moment it happens, so a hide followed by a reveal between two 1 s checks is still seen.
 * A hide or a minimize is the transition itself. A park or the collapse to the pill keeps the window visible and
 * moves or resizes it, so those events sample `rested`. `dismissed` only acts on a countdown the overlay confirmed,
 * so the reveal that opens a countdown cannot cancel it.
 */
export function latchOverlayDismissal(
  win: DismissalSource,
  deps: { rested: () => boolean; dismissed: () => void }
): void {
  win.on('hide', deps.dismissed)
  win.on('minimize', deps.dismissed)
  for (const event of ['resize', 'move'] as const)
    win.on(event, () => {
      if (deps.rested()) deps.dismissed()
    })
}
