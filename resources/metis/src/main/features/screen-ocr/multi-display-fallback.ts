/**
 * Multi-display source matching and empty-screen fallback for one-shot screen capture.
 *
 * Ensures Capture Screen and Summarize Screen work reliably on ANY connected display (built-in,
 * external 4K, ultrawide, portrait, AirPlay/Sidecar, USB-C docks, macOS & Windows):
 * 1. `matchDisplaySource` resolves the requested display across `source.display_id`, `source.id`
 *    (`screen:<id>:0`), and ordinal display index when Electron leaves `display_id` blank.
 * 2. `selectReadableDisplayCapture` checks the cursor display first; if it has only blank wallpaper
 *    or empty desktop menu-bar chrome (e.g. macOS "Finder File Edit View Go Window Help 18:45"), it
 *    scans remaining connected displays (primary display first) and selects the display with real
 *    visible window content, flagging `switched: true` so `displayMismatch` stays accurate.
 */

export interface EncodedDisplayFrame {
  image: string
  width: number
  height: number
  ocrImage?: string
  print: unknown
}

export interface ScreenSourceLike {
  id?: string
  display_id?: string
}

const MIN_READABLE_NON_SPACE_CHARS = 3

/** Standard empty-desktop menu-bar / taskbar / clock / battery tokens that appear even on blank monitors. */
const MENU_BAR_CHROME_WORDS = new Set([
  'finder',
  'metis',
  'métis',
  'asktoto',
  'qa',
  'file',
  'edit',
  'view',
  'go',
  'window',
  'help',
  'apple',
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
  'am',
  'pm',
  'search',
  'start',
  'eng',
  'fra'
])

/** Parse a numeric display id out of an Electron desktopCapturer source id such as `screen:69733382:0`. */
export function parseDisplayIdFromSourceId(sourceId: string | undefined): string {
  if (typeof sourceId !== 'string') return ''
  const match = /^screen:(\d+)(?::\d+)?$/i.exec(sourceId.trim())
  return match ? match[1] : ''
}

/** Resolve the best display id string carried by a desktopCapturer source. */
export function resolveSourceDisplayId(source: ScreenSourceLike): string {
  const direct = String(source.display_id ?? '').trim()
  if (direct) return direct
  return parseDisplayIdFromSourceId(source.id)
}

/**
 * Match a requested Electron Display to its desktopCapturer source across macOS and Windows.
 * Falls back cleanly from exact `display_id` -> `source.id` (`screen:<id>:0`) -> ordinal display index.
 */
export function matchDisplaySource<TSource extends ScreenSourceLike>(
  sources: readonly TSource[],
  requestedDisplayId: number,
  allDisplays: readonly { id: number }[]
): TSource | undefined {
  const reqKey = String(requestedDisplayId)
  const byDisplayId = sources.find((s) => String(s.display_id ?? '').trim() === reqKey)
  if (byDisplayId) return byDisplayId

  const bySourceId = sources.find((s) => parseDisplayIdFromSourceId(s.id) === reqKey)
  if (bySourceId) return bySourceId

  if (sources.length > 0 && sources.length === allDisplays.length) {
    const idx = allDisplays.findIndex((d) => d.id === requestedDisplayId)
    if (idx >= 0 && idx < sources.length) return sources[idx]
  }
  return undefined
}

/** True when OCR extracted meaningful visible text rather than 1-2 char wallpaper noise. */
export function hasReadableScreenText(text: string | null | undefined): boolean {
  if (typeof text !== 'string') return false
  return text.replace(/\s+/g, '').length >= MIN_READABLE_NON_SPACE_CHARS
}

/**
 * Score substantive non-chrome screen text so an empty monitor showing only the macOS menu bar
 * (`Finder File Edit View Go Window Help Mon Nov 30 18:45 100%`) still falls back to a monitor
 * that has real application windows open.
 */
export function substantiveScreenTextScore(text: string | null | undefined): number {
  if (typeof text !== 'string' || !text.trim()) return 0
  const cleaned = text
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, ' ')
    .replace(/\b\d{1,3}%/g, ' ')
    .replace(/\b\d{1,2}\b/g, ' ')
  const tokens = cleaned
    .split(/[^A-Za-zÀ-ÖØ-öø-ÿ0-9]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !MENU_BAR_CHROME_WORDS.has(w.toLowerCase()))
  return tokens.reduce((sum, w) => sum + w.length, 0)
}

export async function selectReadableDisplayCapture<TSource extends ScreenSourceLike>(opts: {
  src: TSource
  matched: TSource | undefined
  sources: readonly TSource[]
  primaryDisplayId?: number | string
  encodeSource: (source: TSource) => Promise<EncodedDisplayFrame | null>
  readText?: ((image: string) => Promise<string | null>) | null
}): Promise<{
  src: TSource
  matched: TSource | undefined
  switched: boolean
  encoded: EncodedDisplayFrame | null
}> {
  const { sources, primaryDisplayId, encodeSource, readText } = opts
  const initialEncoded = await encodeSource(opts.src)
  if (!initialEncoded || initialEncoded.width < 1 || initialEncoded.height < 1 || !initialEncoded.image) {
    return { src: opts.src, matched: opts.matched, switched: false, encoded: initialEncoded }
  }
  if (sources.length <= 1 || typeof readText !== 'function') {
    return { src: opts.src, matched: opts.matched, switched: false, encoded: initialEncoded }
  }

  let initialText: string | null = null
  try {
    initialText = await readText(initialEncoded.ocrImage ?? initialEncoded.image)
  } catch {
    initialText = null
  }
  const initialReadable = hasReadableScreenText(initialText)
  const initialSubstantive = substantiveScreenTextScore(initialText)
  // Fast path: cursor display already has substantive non-chrome window text (>= ~2-3 real words).
  if (initialReadable && initialSubstantive >= 12) {
    return { src: opts.src, matched: opts.matched, switched: false, encoded: initialEncoded }
  }

  const primaryKey = primaryDisplayId !== undefined ? String(primaryDisplayId) : ''
  const others = sources
    .filter((candidate) => candidate !== opts.src)
    .sort((a, b) => {
      const aPrimary = primaryKey !== '' && resolveSourceDisplayId(a) === primaryKey ? 0 : 1
      const bPrimary = primaryKey !== '' && resolveSourceDisplayId(b) === primaryKey ? 0 : 1
      return aPrimary - bPrimary
    })

  let bestFallback: {
    candidate: TSource
    encoded: EncodedDisplayFrame
    readable: boolean
    substantive: number
  } | null = null

  for (const candidate of others) {
    try {
      const altEncoded = await encodeSource(candidate)
      if (!altEncoded || altEncoded.width < 1 || altEncoded.height < 1 || !altEncoded.image) continue
      const altText = await readText(altEncoded.ocrImage ?? altEncoded.image)
      const altReadable = hasReadableScreenText(altText)
      const altSubstantive = substantiveScreenTextScore(altText)
      if (!altReadable) continue
      // Fast-path win: a monitor with genuine substantive application content beats menu-bar chrome.
      if (altSubstantive >= 12 && altSubstantive > initialSubstantive) {
        return {
          src: candidate,
          matched: undefined,
          switched: true,
          encoded: altEncoded
        }
      }
      // Otherwise record the best non-empty fallback and keep scanning remaining displays so
      // an empty menu-bar monitor (substantive=0) never shadows a later monitor with real windows.
      if (
        (altSubstantive > initialSubstantive || !initialReadable) &&
        (!bestFallback || altSubstantive > bestFallback.substantive)
      ) {
        bestFallback = {
          candidate,
          encoded: altEncoded,
          readable: altReadable,
          substantive: altSubstantive
        }
      }
    } catch {
      // Ignore candidate failure and try next display.
    }
  }

  if (bestFallback) {
    return {
      src: bestFallback.candidate,
      matched: undefined,
      switched: true,
      encoded: bestFallback.encoded
    }
  }

  return { src: opts.src, matched: opts.matched, switched: false, encoded: initialEncoded }
}
