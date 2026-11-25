/**
 * screen-layout.ts: turns OCR lines with boxes into the screen-context text an answer model reads.
 *
 * OCR gives lines and where they are; a model reading a flat list loses which text is a sidebar, a heading or a
 * table row. This groups lines into blocks (a paragraph, a list, a sidebar), joins single lines that sit side by
 * side into one row (table cells, toolbars), marks headings by their larger text, orders the blocks the way a
 * person scans a screen (top bar, left sidebar, main content top to bottom, bottom bar) and tags each block with its
 * place on the screen in percent. The model fills in the rest: what the app is, what a chart shows, a misread word.
 *
 * Pure and deterministic: no I/O, no clock. The same lines always give the same text.
 */

import type { NormalizedBox } from './picture-regions'

export interface ScreenTextLine {
  text: string
  /** Box in image pixels, top-left origin. */
  x: number
  y: number
  w: number
  h: number
}

export interface ScreenText {
  width: number
  height: number
  lines: readonly ScreenTextLine[]
}

/** One on-device reading of a frame: OCR lines with boxes, and the picture regions OCR cannot read. */
export interface ScreenReading {
  text: ScreenText
  pictures: NormalizedBox[]
}

/** Shorter than this and the screen is image-heavy or empty: the vision caption reads it better. */
export const SCREEN_TEXT_MIN_USEFUL_CHARS = 40
/** Keeps a dense document screen from crowding out the conversation in the ask prompt. */
export const SCREEN_TEXT_MAX_CHARS = 2_000

/** Bands of the screen read before the main content, as a fraction of its height or width. */
const TOP_BAR = 0.08
const BOTTOM_BAR = 0.93
const LEFT_SIDEBAR = 0.25
/** A single line this much taller than the screen's typical line is a heading. */
const HEADING_RATIO = 1.25
/** Text sizes closer than this are the same style; a heading is usually a quarter or more taller than body text. */
const SAME_SIZE_RATIO = 1.2

/** Where a set of boxes sits. */
interface Box {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** One row of text: a single line, or cells that sit side by side on the same row (a table row, a toolbar). */
interface Row extends Box {
  cells: ScreenTextLine[]
  /** Its text height: the tallest cell. */
  h: number
}

/** Rows that stack into one unit: a paragraph, a list, a sidebar, a table. */
interface Block extends Box {
  rows: Row[]
}

function boxOf(items: ReadonlyArray<{ x: number; y: number; w: number; h: number } | Box>): Box {
  const parts = items.map((i) => ('x0' in i ? i : { x0: i.x, y0: i.y, x1: i.x + i.w, y1: i.y + i.h }))
  return {
    x0: Math.min(...parts.map((p) => p.x0)),
    y0: Math.min(...parts.map((p) => p.y0)),
    x1: Math.max(...parts.map((p) => p.x1)),
    y1: Math.max(...parts.map((p) => p.y1))
  }
}

/** The lower median: with few lines, a heading must not become the "typical" height it is measured against. */
function median(values: number[]): number {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor((sorted.length - 1) / 2)]
}

function similarHeight(a: number, b: number): boolean {
  const small = Math.min(a, b)
  return small > 0 && Math.max(a, b) / small <= SAME_SIZE_RATIO
}

/** Clusters items with a pairwise relation (union-find), keeping each cluster in input order. */
function cluster<T>(items: T[], related: (a: T, b: T) => boolean): T[][] {
  const parent = items.map((_, i) => i)
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (related(items[i], items[j])) parent[find(i)] = find(j)
    }
  }
  const groups = new Map<number, T[]>()
  items.forEach((item, i) => {
    const root = find(i)
    groups.set(root, [...(groups.get(root) ?? []), item])
  })
  return [...groups.values()]
}

/**
 * Two lines are cells of one row: their centres line up, their text is a similar size, they do not overlap, and they
 * are on the same side of the left-sidebar edge (a sidebar item beside a paragraph line is not a table row).
 */
function sameRow(a: ScreenTextLine, b: ScreenTextLine, sidebarEdge: number): boolean {
  if (!similarHeight(a.h, b.h)) return false
  if (Math.abs(a.y + a.h / 2 - (b.y + b.h / 2)) > Math.min(a.h, b.h) / 2) return false
  if (Math.min(a.x + a.w, b.x + b.w) > Math.max(a.x, b.x)) return false
  return a.x + a.w <= sidebarEdge === b.x + b.w <= sidebarEdge
}

/** Two rows belong to one block: stacked closely, overlapping horizontally, of a similar text size and kind. */
function sameBlock(a: Row, b: Row): boolean {
  if (!similarHeight(a.h, b.h)) return false
  // A table row and a line of prose are different things even when they touch.
  if (a.cells.length > 1 !== b.cells.length > 1) return false
  const large = Math.max(a.h, b.h)
  const verticalGap = Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1)
  // Paragraph lines sit a fraction of a line apart, menu and list items up to about one and a half lines.
  if (verticalGap > 1.5 * large) return false
  const overlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)
  if (overlap <= 0) return false
  return Math.abs(a.x0 - b.x0) <= 2 * large || overlap >= 0.5 * Math.min(a.x1 - a.x0, b.x1 - b.x0)
}

function layout(lines: ScreenTextLine[], width: number): Block[] {
  const sidebarEdge = width * LEFT_SIDEBAR
  const rows: Row[] = cluster(lines, (a, b) => sameRow(a, b, sidebarEdge)).map((cells) => {
    const sorted = [...cells].sort((a, b) => a.x - b.x)
    return { cells: sorted, h: Math.max(...sorted.map((c) => c.h)), ...boxOf(sorted) }
  })
  return cluster(rows, sameBlock).map((group) => {
    const sorted = [...group].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)
    return { rows: sorted, ...boxOf(sorted) }
  })
}

/** Scan order: top bar, left sidebar, main content, bottom bar; top to bottom, then left to right within each. */
function band(block: Block, width: number, height: number): number {
  if (block.y1 <= height * TOP_BAR) return 0
  if (block.y0 >= height * BOTTOM_BAR) return 3
  if (block.x1 <= width * LEFT_SIDEBAR) return 1
  return 2
}

function pct(value: number, total: number): number {
  return Math.max(0, Math.min(100, Math.round((value / total) * 100)))
}

function renderBlock(block: Block, width: number, height: number, typicalHeight: number): string {
  const tag = `[${pct(block.x0, width)}-${pct(block.x1, width)}%, ${pct(block.y0, height)}-${pct(block.y1, height)}%]`
  const rowText = (row: Row): string => row.cells.map((c) => c.text).join(' | ')
  if (block.rows.length === 1) {
    const row = block.rows[0]
    const heading = row.cells.length === 1 && typicalHeight > 0 && row.h >= typicalHeight * HEADING_RATIO
    return `${tag} ${heading ? '# ' : ''}${rowText(row)}`
  }
  return `${tag}\n${block.rows.map(rowText).join('\n')}`
}

/** A picture region (picture-regions.ts) as fractions of the screen, with the vision model's caption when it ran. */
export interface ScreenPicture extends NormalizedBox {
  caption?: string
}

/** A caption is one or two sentences; anything longer is the model rambling. */
const MAX_CAPTION_CHARS = 300

function renderPicture(picture: ScreenPicture): string {
  const { x, y, w, h } = picture
  const tag = `[${pct(x, 1)}-${pct(x + w, 1)}%, ${pct(y, 1)}-${pct(y + h, 1)}%]`
  const caption = (picture.caption ?? '').replace(/\s+/g, ' ').trim()
  if (!caption) return `${tag} picture, chart or video (not described)`
  return `${tag} ${caption.length > MAX_CAPTION_CHARS ? `${caption.slice(0, MAX_CAPTION_CHARS)}…` : caption}`
}

/**
 * The screen-context string for an OCR result, or null when the screen has too little text to be worth it (the
 * caller then falls back to the vision caption, exactly as before OCR existed). `pictures` are the regions OCR
 * cannot read; they are listed after the text, with their captions when the on-device vision model described them.
 */
export function formatScreenText(screen: ScreenText, pictures: readonly ScreenPicture[] = []): string | null {
  const { width, height } = screen
  if (!(width > 0 && height > 0)) return null
  const lines = screen.lines
    .map((l) => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() }))
    .filter((l) => l.text.length > 0 && l.w > 0 && l.h > 0 && l.x < width && l.y < height)
    // A stable input order, so the same lines always give the same text whatever order OCR listed them in.
    .sort((a, b) => a.y - b.y || a.x - b.x || a.text.localeCompare(b.text))
  const totalChars = lines.reduce((sum, l) => sum + l.text.length, 0)
  if (totalChars < SCREEN_TEXT_MIN_USEFUL_CHARS) return null
  const typicalHeight = median(lines.map((l) => l.h))
  const blocks = layout(lines, width).sort(
    (a, b) => band(a, width, height) - band(b, width, height) || a.y0 - b.y0 || a.x0 - b.x0
  )
  let body = ''
  for (const block of blocks) {
    const text = renderBlock(block, width, height, typicalHeight)
    if (body.length + text.length + 1 > SCREEN_TEXT_MAX_CHARS) {
      body += body ? '\n[…]' : text.slice(0, SCREEN_TEXT_MAX_CHARS) + '\n[…]'
      break
    }
    body += (body ? '\n' : '') + text
  }
  const pictureLines = [...pictures].sort((a, b) => a.y - b.y || a.x - b.x).map(renderPicture)
  // The framing tells the answer model it is reading a positioned text extract, not a narrated description, and
  // that it may infer what the text does not say.
  return (
    "Text visible on the user's screen (on-device OCR, may contain small misreads). Blocks are in reading order; " +
    '[x-range, y-range] is where each sits, in % of the screen from the top left; # marks a heading; | separates ' +
    'cells on one row.' +
    (pictureLines.length ? ' Pictures, charts and video tiles OCR cannot read are listed at the end.\n' : '\n') +
    body +
    (pictureLines.length ? `\nPictures on screen:\n${pictureLines.join('\n')}` : '')
  )
}
