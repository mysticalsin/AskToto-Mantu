/**
 * Pixel score for each name label. The Teams adapter samples the tile border and the
 * list icon. The bitmap never leaves this function.
 */
import { isTeamsSpeakingPixel } from './color'
import { listIconBox, tilesFromLabels, type OcrLine, type TileBox } from './tiles'

export type PixelOrder = 'rgba' | 'bgra'

export interface ScoreFrame {
  width: number
  height: number
  data: Uint8Array
  order?: PixelOrder
  lines: readonly OcrLine[]
}

export interface NameScore {
  name: string
  score: number
}

export const SPEAKING_SCORE_ON = 0.45
export const SPEAKING_RING = 3
const ICON_SCORE_ON = 0.5
const RING = SPEAKING_RING

interface Rgba {
  r: number
  g: number
  b: number
  a: number
}

function pixelAt(frame: ScoreFrame, x: number, y: number): Rgba | null {
  if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) return null
  const i = (y * frame.width + x) * 4
  if (i < 0 || i + 3 >= frame.data.length) return null
  const order = frame.order === 'bgra' ? 'bgra' : 'rgba'
  const a = frame.data[i + 3] ?? 0
  if (order === 'bgra') {
    return { r: frame.data[i + 2] ?? 0, g: frame.data[i + 1] ?? 0, b: frame.data[i] ?? 0, a }
  }
  return { r: frame.data[i] ?? 0, g: frame.data[i + 1] ?? 0, b: frame.data[i + 2] ?? 0, a }
}

function ratioIn(frame: ScoreFrame, box: TileBox, edgeOnly: boolean): { hit: number; n: number } {
  let hit = 0
  let n = 0
  const x1 = box.x + box.w
  const y1 = box.y + box.h
  for (let y = box.y; y < y1; y++) {
    for (let x = box.x; x < x1; x++) {
      if (edgeOnly) {
        const onEdge = x < box.x + RING || y < box.y + RING || x >= x1 - RING || y >= y1 - RING
        if (!onEdge) continue
      }
      const pixel = pixelAt(frame, x, y)
      if (!pixel || pixel.a < 128) continue
      n += 1
      if (isTeamsSpeakingPixel(pixel.r, pixel.g, pixel.b)) hit += 1
    }
  }
  return { hit, n }
}

function ringScore(frame: ScoreFrame, box: TileBox): number {
  if (box.w < 12 || box.h < 12) return 0
  const border = ratioIn(frame, box, true)
  if (border.n < 12) return 0
  const score = border.hit / border.n
  const inset = RING + 2
  const innerW = box.w - inset * 2
  const innerH = box.h - inset * 2
  if (score >= SPEAKING_SCORE_ON && innerW >= 4 && innerH >= 4) {
    const interior = ratioIn(frame, { ...box, x: box.x + inset, y: box.y + inset, w: innerW, h: innerH }, false)
    if (interior.n >= 4 && interior.hit / interior.n > 0.25) return 0
  }
  return score
}

function contains(box: TileBox, x: number, y: number): boolean {
  return x >= box.x && y >= box.y && x < box.x + box.w && y < box.y + box.h
}

/** The list icon sits beside the name. Pixels inside the video tile are the tile, not the icon. */
function iconScore(frame: ScoreFrame, line: OcrLine, tile: TileBox): number {
  const box = listIconBox(line)
  if (!box) return 0
  let hit = 0
  let n = 0
  for (let y = box.y; y < box.y + box.h; y++) {
    for (let x = box.x; x < box.x + box.w; x++) {
      if (contains(tile, x, y)) continue
      const pixel = pixelAt(frame, x, y)
      if (!pixel || pixel.a < 128) continue
      n += 1
      if (isTeamsSpeakingPixel(pixel.r, pixel.g, pixel.b)) hit += 1
    }
  }
  if (n < 4) return 0
  const score = hit / n
  return score >= ICON_SCORE_ON ? score : 0
}

/** One score per distinct label. 0 means the ring and the list icon are both off. */
export function scoreSpeakingTiles(frame: ScoreFrame): NameScore[] {
  if (!(frame.width > 0 && frame.height > 0)) return []
  if (frame.data.length < frame.width * frame.height * 4) return []
  const tiles = tilesFromLabels(frame.lines, frame.width, frame.height)
  const byName = new Map<string, number>()
  for (const tile of tiles) {
    const line = frame.lines.find((item) => item.text.trim() === tile.name)
    const icon = line ? iconScore(frame, line, tile) : 0
    const score = Math.max(ringScore(frame, tile), icon)
    const prior = byName.get(tile.name)
    if (prior === undefined || score > prior) byName.set(tile.name, score)
  }
  return [...byName.entries()].map(([name, score]) => ({ name, score })).slice(0, 16)
}
