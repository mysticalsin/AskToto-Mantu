/**
 * Pixel score for each name label. The Teams adapter samples the tile border and the
 * list icon. The bitmap never leaves this function.
 */
import { isTeamsSpeakingPixel } from './color'
import { acceptScreenLabel, foldScreenLabel, labelRingOn, paneSpeaking } from './fusion'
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
/** Label-ring and pane hits must clear bindClusters (0.55). Classic ring and icon ratios stay ratios. */
export const FUSION_BIND_SCORE = 0.9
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

function interiorSaturated(frame: ScoreFrame, box: TileBox): boolean {
  const inset = RING + 2
  const innerW = box.w - inset * 2
  const innerH = box.h - inset * 2
  if (innerW < 4 || innerH < 4) return false
  const interior = ratioIn(frame, { ...box, x: box.x + inset, y: box.y + inset, w: innerW, h: innerH }, false)
  return interior.n >= 4 && interior.hit / interior.n > 0.25
}

function usableLines(lines: readonly OcrLine[] | undefined): OcrLine[] {
  if (!Array.isArray(lines)) return []
  return lines.filter((line) => Boolean(line) && typeof line.text === 'string')
}

/** One score per person. 0 means the ring and the list icon are both off. */
export function scoreSpeakingTiles(frame: ScoreFrame): NameScore[] {
  if (!(frame.width > 0 && frame.height > 0)) return []
  if (frame.data.length < frame.width * frame.height * 4) return []
  const lines = usableLines(frame.lines)
  const tiles = tilesFromLabels(lines, frame.width, frame.height)
  const byKey = new Map<string, NameScore>()
  for (const line of lines) {
    const name = acceptScreenLabel(line.text)
    if (!name) continue
    const tile = tiles.find((item) => item.name === line.text.trim())
    if (!tile) continue
    const saturated = interiorSaturated(frame, tile)
    const classic = saturated ? 0 : ringScore(frame, tile)
    const nearby = !saturated && labelRingOn(frame, line) ? FUSION_BIND_SCORE : 0
    const pane = paneSpeaking(frame, line)
    // A red mic owns this row. A ring on a different line of the same person still counts.
    const large = pane === 'muted' ? 0 : iconScore(frame, line, tile)
    const cluster = pane === 'on' ? FUSION_BIND_SCORE : 0
    const fromRing = pane === 'muted' ? nearby : Math.max(classic, nearby)
    const score = Math.max(fromRing, large, cluster)
    const key = foldScreenLabel(name)
    const prior = byKey.get(key)
    if (!prior) byKey.set(key, { name, score })
    else if (score > prior.score) {
      prior.name = name
      prior.score = score
    }
  }
  const out: NameScore[] = []
  const emitted = new Set<string>()
  for (const tile of tiles) {
    const key = foldScreenLabel(tile.name)
    if (emitted.has(key)) continue
    const row = byKey.get(key)
    if (!row) continue
    emitted.add(key)
    out.push(row)
    if (out.length >= 16) break
  }
  return out
}
