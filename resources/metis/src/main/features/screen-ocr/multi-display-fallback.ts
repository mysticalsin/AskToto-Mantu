/**
 * Multi-display empty-screen fallback for one-shot screen capture.
 *
 * When a user keeps the Métis bar on a secondary monitor that has only desktop wallpaper (and Métis
 * itself is hidden from capture via contentProtection), moving the cursor to click Capture Screen
 * makes cursorDisplayId() point at that blank monitor while their real work windows sit on their
 * primary or other display. `desktopCapturer.getSources({ types: ['screen'] })` already returns
 * thumbnails for all connected displays in one OS call; if the cursor's display has no readable
 * text, this helper checks the remaining displays (primary display first) and selects the first
 * display with visible text, flagging `matched: undefined` so `displayMismatch` stays accurate.
 */

export interface EncodedDisplayFrame {
  image: string
  width: number
  height: number
  ocrImage?: string
  print: unknown
}

const MIN_READABLE_NON_SPACE_CHARS = 3

/** True when OCR extracted meaningful visible text rather than blank wallpaper noise. */
export function hasReadableScreenText(text: string | null | undefined): boolean {
  if (typeof text !== 'string') return false
  return text.replace(/\s+/g, '').length >= MIN_READABLE_NON_SPACE_CHARS
}

export async function selectReadableDisplayCapture<TSource extends { display_id?: string }>(opts: {
  src: TSource
  matched: TSource | undefined
  sources: readonly TSource[]
  primaryDisplayId?: number | string
  encodeSource: (source: TSource) => Promise<EncodedDisplayFrame | null>
  readText?: ((image: string) => Promise<string | null>) | null
}): Promise<{
  src: TSource
  matched: TSource | undefined
  encoded: EncodedDisplayFrame | null
}> {
  const { sources, primaryDisplayId, encodeSource, readText } = opts
  const initialEncoded = await encodeSource(opts.src)
  if (!initialEncoded || initialEncoded.width < 1 || initialEncoded.height < 1 || !initialEncoded.image) {
    return { src: opts.src, matched: opts.matched, encoded: initialEncoded }
  }
  if (sources.length <= 1 || !opts.matched || typeof readText !== 'function') {
    return { src: opts.src, matched: opts.matched, encoded: initialEncoded }
  }

  let initialText: string | null = null
  try {
    initialText = await readText(initialEncoded.ocrImage ?? initialEncoded.image)
  } catch {
    initialText = null
  }
  if (hasReadableScreenText(initialText)) {
    return { src: opts.src, matched: opts.matched, encoded: initialEncoded }
  }

  const primaryKey = primaryDisplayId !== undefined ? String(primaryDisplayId) : ''
  const others = sources
    .filter((candidate) => candidate !== opts.src)
    .sort((a, b) => {
      const aPrimary = primaryKey !== '' && String(a.display_id ?? '') === primaryKey ? 0 : 1
      const bPrimary = primaryKey !== '' && String(b.display_id ?? '') === primaryKey ? 0 : 1
      return aPrimary - bPrimary
    })

  for (const candidate of others) {
    try {
      const altEncoded = await encodeSource(candidate)
      if (!altEncoded || altEncoded.width < 1 || altEncoded.height < 1 || !altEncoded.image) continue
      const altText = await readText(altEncoded.ocrImage ?? altEncoded.image)
      if (hasReadableScreenText(altText)) {
        return {
          src: candidate,
          matched: undefined,
          encoded: altEncoded
        }
      }
    } catch {
      // Ignore candidate failure and try next display.
    }
  }

  return { src: opts.src, matched: opts.matched, encoded: initialEncoded }
}
