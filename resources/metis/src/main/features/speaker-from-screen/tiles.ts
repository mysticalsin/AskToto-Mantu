/** OCR name labels become tile boxes. The name sits near the bottom of a Teams tile. */

export interface OcrLine {
  text: string
  x: number
  y: number
  w: number
  h: number
}

export interface TileBox {
  name: string
  x: number
  y: number
  w: number
  h: number
}

function finiteLine(line: OcrLine, width: number, height: number): boolean {
  return (
    Number.isFinite(line.x) &&
    Number.isFinite(line.y) &&
    Number.isFinite(line.w) &&
    Number.isFinite(line.h) &&
    line.w > 0 &&
    line.h > 0 &&
    line.x < width &&
    line.y < height &&
    line.text.trim().length > 0
  )
}

/** Square just left of a name. The participant-list speaking icon sits there. */
export function listIconBox(label: OcrLine): TileBox | null {
  if (!(label.h > 0) || !Number.isFinite(label.x) || !Number.isFinite(label.y)) return null
  const side = Math.max(8, Math.round(label.h))
  return {
    name: label.text.trim(),
    x: Math.round(label.x - side - 2),
    y: Math.round(label.y),
    w: side,
    h: side
  }
}

/** One tile per name label. Side-by-side captions split the row so their borders do not overlap. */
export function tilesFromLabels(lines: readonly OcrLine[], width: number, height: number): TileBox[] {
  if (!(width > 0 && height > 0)) return []
  const labels = lines.filter((line) => finiteLine(line, width, height))
  const sorted = [...labels].sort((a, b) => a.y - b.y || a.x - b.x)
  const tiles: TileBox[] = []
  for (const label of sorted) {
    const above = Math.round(label.h * 7)
    let x = Math.max(0, Math.round(label.x - 8))
    const y = Math.max(0, Math.round(label.y - above))
    let right = Math.min(width, Math.round(label.x + Math.max(label.w + 8, label.h * 12)))
    const sameRow = sorted.filter(
      (other) => other !== label && Math.abs(other.y - label.y) <= Math.max(label.h, other.h)
    )
    const next = sameRow.filter((other) => other.x > label.x).sort((a, b) => a.x - b.x)[0]
    if (next) right = Math.min(right, Math.round((label.x + next.x) / 2))
    const prev = sameRow.filter((other) => other.x < label.x).sort((a, b) => b.x - a.x)[0]
    if (prev) x = Math.max(x, Math.round((prev.x + label.x) / 2))
    const bottom = Math.min(height, Math.round(label.y + label.h + 4))
    const w = right - x
    const h = bottom - y
    if (w >= 8 && h >= 8) tiles.push({ name: label.text.trim(), x, y, w, h })
  }
  return tiles
}
