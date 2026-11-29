/**
 * Make the packaged overlay the key window so the Ask field receives keystrokes.
 *
 * Hover reveal uses showInactive, and an already-visible bar skips reveal.
 * win.focus() then calls activateIgnoringOtherApps:NO, so keys stay in the
 * frontmost app. show() activates (activateIgnoringOtherApps:YES) even when
 * the window is already on screen. Click-through is cleared for that gesture
 * only; Hide rest still ignores the mouse until the person aims at a field.
 */
export { OVERLAY_ASK_TYPING, overlayWorkspacePinOptions } from '@shared/overlay-ask-typing'

export interface OverlayTypingWindow {
  isDestroyed(): boolean
  setFocusable(focusable: boolean): void
  setIgnoreMouseEvents(ignore: boolean): void
  show(): void
  focus(): void
}

let bound: OverlayTypingWindow | null = null

export function bindOverlayTypingTarget(win: OverlayTypingWindow): void {
  bound = win
}

export function focusBoundOverlayForAsk(): void {
  if (!bound) return
  focusOverlayForAskTyping(bound)
}

export function focusOverlayForAskTyping(win: OverlayTypingWindow): void {
  if (win.isDestroyed()) return
  try {
    win.setFocusable(true)
  } catch {
    /* headless */
  }
  try {
    win.setIgnoreMouseEvents(false)
  } catch {
    /* headless */
  }
  try {
    win.show()
  } catch {
    /* headless */
  }
  try {
    win.focus()
  } catch {
    /* headless */
  }
}

export function isOverlayTypingWindow(value: object): value is OverlayTypingWindow {
  const win = value as Partial<OverlayTypingWindow>
  return (
    typeof win.isDestroyed === 'function' &&
    typeof win.setFocusable === 'function' &&
    typeof win.setIgnoreMouseEvents === 'function' &&
    typeof win.show === 'function' &&
    typeof win.focus === 'function'
  )
}
