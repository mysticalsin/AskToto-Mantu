/** Channel the overlay renderer uses when a text field needs the key window. No payload. */
export const OVERLAY_ASK_TYPING = 'overlay:ask-typing'

/**
 * macOS workspace pin for an app that is already UIElement (LSUIElement).
 * Skipping the process-type flip keeps the window able to become key.
 * visibleOnFullScreen still joins fullscreen spaces.
 */
export interface OverlayWorkspacePin {
  visibleOnFullScreen: true
  skipTransformProcessType: true
}

export function overlayWorkspacePinOptions(): OverlayWorkspacePin {
  return { visibleOnFullScreen: true, skipTransformProcessType: true }
}

export interface TypingFieldLike {
  tagName: string
  type?: string
  disabled?: boolean
  readOnly?: boolean
  clientRects: number
}

const TEXT_INPUT = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number'])

/** A visible, writable text field. Checkboxes, buttons and hidden controls are not Ask typing. */
export function isAskTypingField(field: TypingFieldLike | null | undefined): boolean {
  if (!field || typeof field.tagName !== 'string') return false
  if (field.disabled || field.readOnly) return false
  if (!(field.clientRects > 0)) return false
  const tag = field.tagName.toLowerCase()
  if (tag === 'textarea') return true
  if (tag !== 'input') return false
  const type = typeof field.type === 'string' ? field.type.toLowerCase() : 'text'
  return TEXT_INPUT.has(type)
}
