/**
 * Owner-readable previews of the argument VALUES a write call would send. The confirm card is drawn from this, so it
 * is bounded (value and count), truncated with a visible marker, and escapes every character that could hide or
 * reorder text (controls, zero-width, bidi overrides) instead of dropping it: what is approved is what is shown.
 */
export interface ArgPreview {
  key: string
  /** Escaped, at most PREVIEW_CHARS of the value, followed by a visible marker when cut. */
  preview: string
  /** Length of the whole value as it would be sent. */
  length: number
  truncated: boolean
}

export const ARG_PREVIEW_CHARS = 200
export const ARG_PREVIEW_MAX_ARGS = 16
const KEY_CHARS = 64

// C0/C1 controls, line/paragraph separators, zero-width and directional marks, bidi embeddings/isolates, BOM.
const isHidden = (cp: number): boolean =>
  cp <= 0x1f ||
  (cp >= 0x7f && cp <= 0x9f) ||
  (cp >= 0x200b && cp <= 0x200f) ||
  (cp >= 0x2028 && cp <= 0x202e) ||
  (cp >= 0x2060 && cp <= 0x2069) ||
  cp === 0xfeff

const escapeHidden = (text: string): string =>
  Array.from(text, (c) => {
    const cp = c.codePointAt(0) as number
    return isHidden(cp) ? `\\u{${cp.toString(16).toUpperCase().padStart(4, '0')}}` : c
  }).join('')

const valueText = (value: unknown): string => {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return '[unprintable]'
  }
}

export function previewArgs(args: Record<string, unknown>): { args: ArgPreview[]; moreArgs: number } {
  const entries = Object.entries(args)
  const shown = entries.slice(0, ARG_PREVIEW_MAX_ARGS).map(([key, value]): ArgPreview => {
    const points = Array.from(valueText(value))
    const truncated = points.length > ARG_PREVIEW_CHARS
    const head = escapeHidden(points.slice(0, ARG_PREVIEW_CHARS).join(''))
    return {
      key: escapeHidden(key).slice(0, KEY_CHARS),
      preview: truncated ? `${head}… [+${points.length - ARG_PREVIEW_CHARS} more characters]` : head,
      length: points.length,
      truncated
    }
  })
  return { args: shown, moreArgs: Math.max(0, entries.length - ARG_PREVIEW_MAX_ARGS) }
}
