/**
 * picture-regions.ts: finds the parts of a screen frame that are pictures rather than text or flat interface:
 * charts, photos, diagrams, video tiles. OCR reads the words; these regions are what it cannot read, so the screen
 * context can say where they are and, when the on-device vision model is installed, what they show.
 *
 * Method: the frame is cut into a grid of small cells. A cell is "busy" when its pixels vary a lot or are strongly
 * coloured; flat backgrounds, panels and whitespace are not. Cells that hold OCR text are masked out, so a paragraph
 * is never mistaken for a picture. Busy cells that touch form regions; only large, reasonably filled regions are kept,
 * which drops icons, buttons and borders. Charts keep their axis labels inside the region because the region is the
 * bounding box around them.
 *
 * Pure and deterministic over a raw 4-byte-per-pixel bitmap (Electron's nativeImage.toBitmap(); channel order does
 * not matter to the measures used). A 1280x720 frame costs a few milliseconds.
 */

/** A rectangle as fractions of the frame, top-left origin. */
export interface NormalizedBox {
  x: number
  y: number
  w: number
  h: number
}

export interface Bitmap {
  /** 4 bytes per pixel, row-major, no padding. */
  data: Uint8Array
  width: number
  height: number
}

/** About 45 cells along the short edge: fine enough for a chart, coarse enough to ignore anti-aliasing. */
const CELLS_ON_SHORT_EDGE = 45
/** Brightness spread (0-255 scale) above which a cell is detailed content, not a flat surface. */
const BUSY_STDDEV = 16
/** Mean per-pixel channel spread above which a cell is strongly coloured (photos, coloured chart series). */
const BUSY_COLOUR = 38
/** Below this brightness spread a cell is a flat fill, whatever its colour. */
const FLAT_STDDEV = 5
/** A region smaller than this share of the frame is an icon or a button, not a picture. */
const MIN_AREA = 0.02
const MIN_SIDE = 0.06
/** Busy cells must fill at least this share of their region's bounding box. */
const MIN_FILL = 0.3
export const MAX_PICTURES = 4

function overlaps(a: NormalizedBox, b: NormalizedBox): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/**
 * The picture regions of a frame, largest first, at most MAX_PICTURES. `textBoxes` are the OCR line boxes as
 * fractions of the frame; they are grown by half a line so the gaps between words and lines are masked too.
 */
export function findPictureRegions(bitmap: Bitmap, textBoxes: readonly NormalizedBox[]): NormalizedBox[] {
  const { data, width, height } = bitmap
  if (width < 32 || height < 32 || data.length < width * height * 4) return []
  const cell = Math.max(6, Math.round(Math.min(width, height) / CELLS_ON_SHORT_EDGE))
  const cols = Math.floor(width / cell)
  const rows = Math.floor(height / cell)
  const masks = textBoxes.map((b) => {
    const pad = b.h / 2
    return { x: b.x - pad, y: b.y - pad, w: b.w + 2 * pad, h: b.h + 2 * pad }
  })
  const busy = new Uint8Array(cols * rows)
  const step = cell >= 12 ? 2 : 1
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const box = { x: (c * cell) / width, y: (r * cell) / height, w: cell / width, h: cell / height }
      if (masks.some((m) => overlaps(m, box))) continue
      let n = 0
      let sum = 0
      let sumSq = 0
      let colour = 0
      for (let y = r * cell; y < (r + 1) * cell; y += step) {
        let i = (y * width + c * cell) * 4
        for (let x = 0; x < cell; x += step, i += 4 * step) {
          const a = data[i]
          const b = data[i + 1]
          const d = data[i + 2]
          const lum = (a + b + d) / 3
          sum += lum
          sumSq += lum * lum
          colour += Math.max(a, b, d) - Math.min(a, b, d)
          n++
        }
      }
      const mean = sum / n
      const stddev = Math.sqrt(Math.max(0, sumSq / n - mean * mean))
      // A strongly coloured cell counts only with some texture: a solid coloured panel or rail is interface.
      if (stddev > BUSY_STDDEV || (colour / n > BUSY_COLOUR && stddev > FLAT_STDDEV)) busy[r * cols + c] = 1
    }
  }
  const seen = new Uint8Array(cols * rows)
  const regions: Array<NormalizedBox & { area: number }> = []
  for (let start = 0; start < busy.length; start++) {
    if (!busy[start] || seen[start]) continue
    let c0 = cols
    let r0 = rows
    let c1 = 0
    let r1 = 0
    let count = 0
    const stack = [start]
    seen[start] = 1
    while (stack.length) {
      const i = stack.pop() as number
      const r = Math.floor(i / cols)
      const c = i % cols
      count++
      c0 = Math.min(c0, c)
      r0 = Math.min(r0, r)
      c1 = Math.max(c1, c)
      r1 = Math.max(r1, r)
      // 8-neighbourhood: chart lines and photo edges run diagonally.
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const nr = r + dr
          const nc = c + dc
          if (nr < 0 || nc < 0 || nr >= rows || nc >= cols) continue
          const j = nr * cols + nc
          if (busy[j] && !seen[j]) {
            seen[j] = 1
            stack.push(j)
          }
        }
      }
    }
    const box = {
      x: (c0 * cell) / width,
      y: (r0 * cell) / height,
      w: ((c1 - c0 + 1) * cell) / width,
      h: ((r1 - r0 + 1) * cell) / height
    }
    const fill = count / ((c1 - c0 + 1) * (r1 - r0 + 1))
    if (box.w * box.h >= MIN_AREA && box.w >= MIN_SIDE && box.h >= MIN_SIDE && fill >= MIN_FILL) {
      regions.push({ ...box, area: box.w * box.h })
    }
  }
  return regions
    .sort((a, b) => b.area - a.area || a.y - b.y || a.x - b.x)
    .slice(0, MAX_PICTURES)
    .map(({ x, y, w, h }) => ({ x, y, w, h }))
}
