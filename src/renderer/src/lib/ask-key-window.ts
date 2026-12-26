import { isAskTypingField, type TypingFieldLike } from '@shared/overlay-ask-typing'

/** A hung key-window request must not block the next click. */
export const ASK_KEY_WINDOW_MS = 1000

export interface AskFieldNode extends TypingFieldLike {
  closest?(selector: string): AskFieldNode | null
  getClientRects?(): ArrayLike<unknown>
  focus?(): void
}

export interface AskKeyDocument {
  readonly activeElement: unknown
  addEventListener(type: string, listener: (event: { target: unknown }) => void, capture?: boolean): void
  removeEventListener(type: string, listener: (event: { target: unknown }) => void, capture?: boolean): void
}

export interface ViewSize {
  width: number
  height: number
}

export interface FieldRect {
  width?: number
  height?: number
  top?: number
  bottom?: number
  left?: number
  right?: number
}

/**
 * A laid-out field the person can see. The open bar is at least 44px tall.
 * Hide rest is a 1–8px hairline, so a short window is not a typing surface
 * even when a field still has a layout rect. An unmeasured stub counts as
 * visible only inside a window tall enough to type in.
 */
export function fieldOnScreen(rect: FieldRect | undefined, view: ViewSize): boolean {
  if (!rect) return false
  if (!(view.width >= 24) || !(view.height >= 24)) return false
  if (typeof rect.width !== 'number' || typeof rect.height !== 'number') return true
  if (!(rect.width > 0) || !(rect.height > 0)) return false
  const top = rect.top ?? 0
  const bottom = rect.bottom ?? top + rect.height
  const left = rect.left ?? 0
  const right = rect.right ?? left + rect.width
  return bottom > 0 && top < view.height && right > 0 && left < view.width
}

function firstRect(field: AskFieldNode): FieldRect | undefined {
  try {
    const rects = field.getClientRects?.()
    if (!rects || rects.length === 0) return undefined
    return rects[0] as FieldRect
  } catch {
    return undefined
  }
}

function currentView(): ViewSize {
  const view = globalThis.window as { innerWidth?: number; innerHeight?: number } | undefined
  if (view && typeof view.innerWidth === 'number' && typeof view.innerHeight === 'number') {
    return { width: view.innerWidth, height: view.innerHeight }
  }
  return { width: Number.POSITIVE_INFINITY, height: Number.POSITIVE_INFINITY }
}

/** The text field under the event, or null when the target cannot accept typing. */
export function askTypingElement(target: unknown, view: ViewSize = currentView()): AskFieldNode | null {
  if (!target || typeof target !== 'object') return null
  const node = target as AskFieldNode
  if (typeof node.closest !== 'function') return null
  const field = node.closest('input, textarea')
  if (!field) return null
  const rect = firstRect(field)
  if (!rect || !fieldOnScreen(rect, view)) return null
  if (
    !isAskTypingField({
      tagName: field.tagName,
      type: field.type,
      disabled: field.disabled,
      readOnly: field.readOnly,
      clientRects: 1
    })
  )
    return null
  return field
}

function isPromise(value: unknown): value is Promise<unknown> {
  return value !== null && typeof value === 'object' && 'then' in value
}

/**
 * Pointer-down on a writable field asks main to make the overlay the key
 * window, then focus the field if the click did not. Capture phase, so a
 * later handler cannot swallow the gesture first. A focus-in is not a
 * request: a finished answer focuses the field and must leave the meeting
 * the key window. Buttons do not ask.
 */
export function bindAskKeyWindow(doc: AskKeyDocument, focusWindow: (() => unknown) | undefined): () => void {
  if (typeof focusWindow !== 'function') return () => undefined
  let busy = false
  let pending: AskFieldNode | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  const finish = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    const field = pending
    pending = null
    if (!field) {
      busy = false
      return
    }
    // Clear busy only after focus(), so a thrown focus cannot leave the next click stuck.
    if (doc.activeElement !== field) {
      try {
        field.focus?.()
      } catch {
        /* detached */
      }
    }
    busy = false
  }
  const onIntent = (event: { target: unknown }): void => {
    if (busy) return
    const field = askTypingElement(event.target)
    if (!field) return
    busy = true
    pending = field
    timer = setTimeout(finish, ASK_KEY_WINDOW_MS)
    try {
      const result = focusWindow()
      if (isPromise(result)) void Promise.resolve(result).then(finish, finish)
      else finish()
    } catch {
      finish()
    }
  }
  doc.addEventListener('pointerdown', onIntent, true)
  return () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
    pending = null
    busy = false
    doc.removeEventListener('pointerdown', onIntent, true)
  }
}
